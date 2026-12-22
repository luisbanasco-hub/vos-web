/**
 * vos.chat/{page_slug} — la página pública de cada negocio, renderizada en el
 * servidor (Vercel serverless). HTML real: Google ve el contenido, no una
 * cáscara que se llena con JavaScript.
 *
 * Datos: GET {ENGINE}/api/public/page/:pageSlug (vos-app). El 404 del motor
 * (inexistente / no publicada / slug inválido, indistinguibles a propósito) se
 * traduce acá a un 404 real con una página genérica que tampoco revela nada.
 *
 * REGLA DURA: nunca se inventa un dato. Cada bloque se renderiza SOLO si el
 * motor lo devolvió — sin huecos, sin "sin dirección". Y si el motor está
 * caído, esta página falla sola: el resto de vos.chat es estático y ni se
 * entera.
 *
 * Caché en dos capas (argumento en el PR):
 *   1. CDN de Vercel: s-maxage=300 + stale-while-revalidate=60 — la mayoría de
 *      las visitas ni llegan a esta función. Un cambio o una despublicación se
 *      ve en 6 minutos como mucho.
 *   2. Memoria del proceso (por instancia caliente): TTL 5 min, y las entradas
 *      viejas (hasta 24 h) sirven de red de emergencia si el motor no responde
 *      — mejor una página de hace una hora que un error.
 */

const { createHash } = require('node:crypto');

const ENGINE = process.env.VOS_ENGINE_URL || 'https://vos-hnqb.onrender.com';
const TTL_OK_MS = 5 * 60 * 1000;        // frescura normal
const TTL_MISS_MS = 60 * 1000;          // 404: reintentar pronto (quizá publicó recién)
const STALE_RESCUE_MS = 24 * 60 * 60 * 1000; // hasta dónde sirve una copia vieja si el motor cayó
const FETCH_TIMEOUT_MS = 5000;

// ── Cache en memoria, ACOTADA (H6) ───────────────────────────────────────────
//
// DOS Maps y no uno, a proposito. Con un solo Map compartido, un barrido de
// slugs inexistentes —que es gratis de hacer, las URLs son publicas— desalojaria
// las copias de rescate de los negocios REALES para hacerle lugar a basura. Con
// dos, ese barrido solo llena `missCache`, que descarta sus propias entradas, y
// no puede tocar una sola copia de rescate. La caja que hay que proteger es esa.
//
// Antes no habia ni tope ni descarte: `cache.set` sin `delete`, `clear` ni
// control de tamano, asi que cada slug distinto dejaba una entrada para siempre
// en cada instancia caliente.
const OK_MAX = 500;    // negocios con copia de rescate viva
const MISS_MAX = 1000; // slugs que el motor dijo que no existen

const okCache = new Map();   // slug -> { at, page, publishedAt }
const missCache = new Map(); // slug -> { at }

/** Entrada viva, o `null`. Una vencida se descarta al leerla: ese es el vencimiento. */
function cacheGet(map, slug, maxAgeMs, now) {
  const hit = map.get(slug);
  if (!hit) return null;
  if (now - hit.at >= maxAgeMs) { map.delete(slug); return null; }
  return hit;
}

/**
 * Guarda y mantiene el tope. Primero se van las vencidas, que son puro lastre;
 * si aun sobra, la mas vieja por insercion. El `delete` previo reinserta al
 * final, asi una entrada que se refresca no queda cerca del corte.
 */
function cacheSet(map, slug, entry, max, maxAgeMs, now) {
  map.delete(slug);
  map.set(slug, entry);
  if (map.size <= max) return;
  for (const [k, v] of map) if (now - v.at >= maxAgeMs) map.delete(k);
  while (map.size > max) map.delete(map.keys().next().value);
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ── Esquemas permitidos en un href (M-03) ────────────────────────────────────
//
// `esc()` impide ROMPER el atributo, pero no impide que el valor entero sea
// `javascript:...`. Un dueño que escribe eso en el campo de sitio web publica en
// vos.chat un link que ejecuta código al hacer clic. Y no es "se ataca a sí
// mismo": todas las páginas viven bajo el MISMO origen, vos.chat/{slug}, así que
// lo que se ejecute ahí comparte origen con las demás páginas y con todo lo que
// vos.chat guarde en ese origen. Además el link se lo mandamos a SUS clientes.
//
// ALLOWLIST, NUNCA BLOCKLIST. Filtrar la cadena "javascript:" es la defensa que
// se saltea con mayúsculas, espacios, tabs o saltos de línea — medido con el
// parser nativo: `JaVaScRiPt:`, `java\nscript:` y ` javascript:` terminan los
// tres en `protocol === 'javascript:'`. Parsear y aceptar sólo esquemas conocidos
// no tiene esa clase de agujero, porque la pregunta se la contesta el mismo
// parser que después va a usar el browser.
//
// Se devuelve `parsed.href` —la serialización canónica del parser— y no la
// cadena original: lo que emitimos es exactamente lo que el parser leyó.

/** Sitio web del negocio: lo tipea una persona. Ver `http:` en el PR. */
const SCHEMES_WEBSITE = new Set(['https:', 'http:']);
/** Links que arma una máquina (motor o Google Places): no hay caso http legítimo. */
const SCHEMES_MACHINE = new Set(['https:']);
/** Sólo para el link de teléfono. */
const SCHEMES_TEL = new Set(['tel:']);

/**
 * URL absoluta y de esquema permitido, o `null`.
 *
 * `null` significa NO RENDERIZAR EL LINK — nunca un href vacío, un `#`, ni el
 * valor mostrado igual sin enlazar el href. Un valor relativo (`misitio.com.ar`)
 * tampoco pasa: `new URL()` lo rechaza, y enlazarlo apuntaría a vos.chat.
 *
 * @param {*} raw
 * @param {Set<string>} allowed esquemas aceptados, con los dos puntos incluidos
 * @returns {string|null}
 */
function safeHref(raw, allowed) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null; // no parsea como URL absoluta
  }
  if (!allowed.has(parsed.protocol)) return null;
  return parsed.href;
}

// Un handle de Instagram real es `[A-Za-z0-9._]`, hasta 30. Acá el esquema y el
// host los ponemos nosotros, así que no hay riesgo de origen — pero un valor que
// no es un handle sólo produce un link muerto, y un link muerto en la página de
// un negocio es peor que no mostrar la fila.
const INSTAGRAM_HANDLE = /^[A-Za-z0-9._]{1,30}$/;

// ── Slugs que son de vos.chat, no de un negocio (H3) ─────────────────────────
//
// El rewrite `/:pageSlug` de vercel.json es un catch-all: cualquier URL de un
// solo segmento cae en esta funcion. `/privacidad` y `/terminos` —la URL que
// alguien tipea sin `.html`, o la que se carga en el App Review de Meta—
// terminaban preguntandole al motor por un tenant llamado "privacidad" y
// publicando "Aca no hay nada" en la pagina de politica de privacidad.
//
// La defensa de verdad son los rewrites explicitos ANTES del catch-all, que ya
// estan en vercel.json. Esto es la segunda linea, y es la unica de las dos que
// se puede verificar sin desplegar: pase lo que pase con el ruteo, el motor
// nunca recibe una consulta por un path que es de este repo.
//
// La lista es solo lo que este repo OCUPA de verdad, donde el conflicto existe:
// un archivo estatico y la pagina de un negocio no pueden vivir en la misma
// URL. No se reservan nombres "por las dudas" (`robots`, `admin`, `shop`…):
// eso le sacaria slugs legitimos a los negocios y, sobre todo, la lista
// autoritativa de reservados es una decision de vos-app, no de acá.
// Rutas que ocupa este repo: las estáticas y los artículos (build.mjs).
const RESERVED_SLUGS = new Set([
  'api', 'index', 'privacidad', 'terminos', 'videos', 'en', 'pt',
  'whatsapp-para-desarrolladoras-inmobiliarias', 'precalificar-interesados-inmobiliarios', 'proyecto-en-pozo-consultas-whatsapp',
]);

const FAVICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'%3E%3Crect width='40' height='40' rx='9' fill='%2312302A'/%3E%3Ctext x='7' y='27' font-family='Arial,sans-serif' font-weight='900' font-size='20' fill='%23F6F3EC'%3Ev%3C/text%3E%3Ccircle cx='28' cy='25' r='3.4' fill='%238CCBA6'/%3E%3C/svg%3E";

// Misma identidad que index.html: verde hondo, crema y el verde señal, Archivo
// para los títulos, DM Sans para el cuerpo. Teléfono primero: una columna,
// CTA de WhatsApp fija abajo, tipografías fluidas.
const BASE_CSS = `
:root{--ink:#0B1F1A;--hondo:#12302A;--senal:#8CCBA6;--crema:#F6F3EC;--suave:#DCE5DF;--linea:rgba(220,229,223,.18)}
*{box-sizing:border-box}html,body{margin:0}
body{font-family:'DM Sans',system-ui,sans-serif;background:var(--hondo);color:var(--crema);-webkit-font-smoothing:antialiased;min-height:100vh}
.wrap{max-width:560px;margin:0 auto;padding:34px 22px 120px}
h1{font-family:'Archivo',system-ui,sans-serif;font-weight:800;font-size:clamp(30px,8vw,42px);line-height:1.06;letter-spacing:-.02em;margin:10px 0 0;color:var(--crema)}
.rubro{font-weight:700;font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--senal);margin:14px 0 0}
.sec{margin-top:34px}
.sec h2{font-family:'Archivo',system-ui,sans-serif;font-weight:700;font-size:20px;color:var(--suave);margin:0 0 12px}
.cat{list-style:none;margin:0;padding:0}
.cat li{display:flex;justify-content:space-between;gap:14px;align-items:baseline;padding:11px 0;border-bottom:1px solid var(--linea);font-size:16px}
.cat li:last-child{border-bottom:none}
.cat .p{font-weight:700;color:var(--senal);white-space:nowrap}
.info p{margin:0 0 10px;font-size:15.5px;line-height:1.55;color:var(--suave)}
.info a{color:var(--senal)}
.wa-bar{position:fixed;left:0;right:0;bottom:0;padding:14px 22px calc(14px + env(safe-area-inset-bottom));background:linear-gradient(transparent,rgba(18,48,42,.88) 34%,#12302A 78%)}
.wa-btn{display:flex;align-items:center;justify-content:center;gap:10px;max-width:516px;margin:0 auto;height:56px;border-radius:999px;background:var(--senal);color:var(--ink);font-weight:800;font-size:17px;text-decoration:none}
.wa-btn svg{flex:none}
.foot{margin-top:44px;font-size:13px;color:#B9C7BF}
.foot a{color:var(--suave);text-decoration:none}
`;

function head({ title, description, url, jsonLd }) {
  return `<!DOCTYPE html>
<html lang="es-AR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="icon" href="${FAVICON}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="vos.chat">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
${url ? `<meta property="og:url" content="${esc(url)}">\n<link rel="canonical" href="${esc(url)}">` : ''}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wght@500;700;800&family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,700&display=swap" rel="stylesheet">
${jsonLd ? `<script type="application/ld+json">${jsonLd}</script>` : ''}
<style>${BASE_CSS}</style>
</head>`;
}

const WA_ICON = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3c5 0 9 3.6 9 8s-4 8-9 8c-1.1 0-2.2-.16-3.2-.46L4 20l1.2-3.7C3.8 15 3 13.6 3 11c0-4.4 4-8 9-8Z" fill="#0B1F1A"/></svg>`;

/** Descripción SOLO con datos reales presentes, para <meta> y OG. */
function buildDescription(page) {
  const bits = [];
  if (page.category) bits.push(page.category);
  if (page.contact?.address) bits.push(page.contact.address);
  bits.push('Escribinos por WhatsApp y te contestamos al toque.');
  return bits.join(' · ');
}

/** JSON-LD LocalBusiness — solo campos que mapean limpio; nada inventado ni
 * forzado (los horarios son texto libre del negocio: no se disfrazan de
 * openingHoursSpecification, y los precios son strings: no van al schema). */
function buildJsonLd(page, url) {
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name: page.name,
    url,
  };
  if (page.contact?.phone) ld.telephone = page.contact.phone;
  if (page.contact?.address) ld.address = { '@type': 'PostalAddress', streetAddress: page.contact.address };
  // Por la MISMA allowlist y con los MISMOS Sets que el HTML (M-03). Antes
  // estos dos salian crudos: es inerte como XSS —el JSON-LD es un data block y
  // el `<` va escapado— pero un `javascript:` o un `misitio.com.ar` relativo,
  // que el HTML descarta y no enlaza, llegaban igual al structured data que lee
  // Google, como URLs invalidas en `sameAs`. Se emite la serializacion canonica
  // del parser, que es exactamente la misma cadena que termina en el href.
  const sameAs = [];
  const websiteLd = safeHref(page.contact?.website, SCHEMES_WEBSITE);
  const mapsLd = safeHref(page.contact?.maps_uri, SCHEMES_MACHINE);
  if (websiteLd) sameAs.push(websiteLd);
  if (mapsLd) sameAs.push(mapsLd);
  if (sameAs.length) ld.sameAs = sameAs;
  if (Array.isArray(page.catalog) && page.catalog.length) {
    ld.makesOffer = page.catalog.slice(0, 20).map((p) => ({ '@type': 'Offer', itemOffered: { '@type': 'Product', name: p.name } }));
  }
  return JSON.stringify(ld).replace(/</g, '\\u003c');
}

function renderBusiness(page, url, jsonLd = buildJsonLd(page, url)) {
  const c = page.contact || {};
  const infoRows = [];
  // Todo href que salga de datos del tenant pasa por safeHref(). Si no valida,
  // la fila se renderiza SIN el link (o no se renderiza), nunca con un link roto.
  const mapsHref = safeHref(c.maps_uri, SCHEMES_MACHINE);
  const websiteHref = safeHref(c.website, SCHEMES_WEBSITE);
  // El `tel:` lo componemos nosotros a partir de los dígitos del número; se
  // valida igual, y sin un solo dígito no hay link que valga.
  const telDigits = String(c.phone ?? '').replace(/[^+\d]/g, '');
  const telHref = /\d/.test(telDigits) ? safeHref(`tel:${telDigits}`, SCHEMES_TEL) : null;
  const igHandle = String(c.instagram ?? '').replace(/^@/, '');
  const igHref = INSTAGRAM_HANDLE.test(igHandle) ? `https://instagram.com/${igHandle}` : null;

  if (c.address) infoRows.push(`<p>${esc(c.address)}${mapsHref ? ` · <a href="${esc(mapsHref)}" rel="noopener">Cómo llegar</a>` : ''}</p>`);
  if (Array.isArray(c.hours)) for (const h of c.hours) infoRows.push(`<p>${esc(h)}</p>`);
  // Sin href válido el teléfono se sigue MOSTRANDO: es un dato útil por sí solo
  // y no depende de que se pueda enlazar.
  if (c.phone) infoRows.push(`<p>${telHref ? `<a href="${esc(telHref)}">${esc(c.phone)}</a>` : esc(c.phone)}</p>`);
  if (websiteHref) infoRows.push(`<p><a href="${esc(websiteHref)}" rel="noopener">${esc(String(c.website).replace(/^https?:\/\//, ''))}</a></p>`);
  if (igHref) infoRows.push(`<p><a href="${esc(igHref)}" rel="noopener">${esc(c.instagram)}</a></p>`);

  const catalogRows = (Array.isArray(page.catalog) ? page.catalog : [])
    .map((p) => `<li><span>${esc(p.name)}</span>${p.price ? `<span class="p">${esc(p.price)}</span>` : ''}</li>`)
    .join('');

  // wa_link lo ARMA EL MOTOR (`https://wa.me/${digits}` en business-page.js), no
  // sale de la fila del tenant. Se valida igual: esta capa no confía en la de
  // arriba, y si mañana ese link pasara a ser configurable el agujero ya está
  // tapado. Sin link válido no hay barra de WhatsApp — mejor sin botón que con
  // un botón que lleva a cualquier lado.
  const waHref = safeHref(page.wa_link, SCHEMES_MACHINE);

  return `${head({ title: `${page.name} · WhatsApp`, description: buildDescription(page), url, jsonLd })}
<body>
<main class="wrap">
  ${page.category ? `<p class="rubro">${esc(page.category)}</p>` : ''}
  <h1>${esc(page.name)}</h1>
  ${catalogRows ? `<section class="sec"><h2>Qué ofrecemos</h2><ul class="cat">${catalogRows}</ul></section>` : ''}
  ${infoRows.length ? `<section class="sec info"><h2>Dónde y cuándo</h2>${infoRows.join('')}</section>` : ''}
  <p class="foot">Atendemos por WhatsApp con <a href="https://vos.chat" rel="noopener">VOS</a>.</p>
</main>
${waHref ? `<div class="wa-bar"><a class="wa-btn" href="${esc(waHref)}" rel="noopener">${WA_ICON}Escribinos por WhatsApp</a></div>` : ''}
</body>
</html>`;
}

function renderNotFound() {
  return `${head({ title: 'Página no encontrada · vos.chat', description: 'Esta dirección no corresponde a ninguna página publicada.' })}
<body>
<main class="wrap">
  <h1>Acá no hay nada</h1>
  <section class="sec info">
    <p>Esta dirección no corresponde a ninguna página publicada en vos.chat.</p>
    <p>Si te pasaron este link, pedile al negocio que lo revise — y si el negocio sos vos, publicá tu página desde tu panel.</p>
    <p><a href="https://vos.chat">← Volver a vos.chat</a></p>
  </section>
</main>
</body>
</html>`;
}

function renderUnavailable() {
  return `${head({ title: 'Un momento · vos.chat', description: 'La página no está disponible en este instante.' })}
<body>
<main class="wrap">
  <h1>Un momento…</h1>
  <section class="sec info">
    <p>No pudimos cargar esta página justo ahora. Probá de nuevo en un ratito — el negocio sigue atendiendo por WhatsApp.</p>
  </section>
</main>
</body>
</html>`;
}

// ── Headers de seguridad (mitad de B-03) ─────────────────────────────────────
//
// Se ponen acá, en la respuesta de esta función, y no en `vercel.json`: eso
// alcanzaría también a index.html y a los videos, que son otra superficie y otra
// decisión. Acá el alcance es exactamente la página pública de un negocio.
//
// La CSP describe lo que la página REALMENTE usa hoy, nada más:
//   default-src 'none'  — nada está permitido salvo lo que se nombra abajo.
//   style-src           — el <style> inline con BASE_CSS, más la hoja de Google
//                         Fonts. 'unsafe-inline' y no un hash: el hash de un CSS
//                         constante se rompe en silencio con cualquier retoque
//                         de estilo, y acá no hay CSS que venga del tenant.
//   font-src            — los .woff2 de Google Fonts salen de otro host.
//   img-src data:       — el favicon es un data: URI; no hay <img> en la página
//                         (el ícono de WhatsApp es un <svg> inline).
//   script-src          — la página no corre una sola línea de JavaScript, así
//                         que 'none'. La única excepción es el HASH del bloque
//                         JSON-LD. Según la spec un `type="application/ld+json"`
//                         es un data block y ni siquiera llega al chequeo de
//                         CSP, pero los browsers no siempre coincidieron y la
//                         propia documentación de Google recomienda nonce o
//                         hash. No pude medirlo en un browser en esta máquina,
//                         y romper el structured data —la razón por la que esta
//                         función existe— se nota tarde y mal. Con el hash la
//                         pregunta desaparece: vale bajo cualquier lectura.
//                         Hash y no nonce, porque la respuesta la cachea el CDN
//                         5 minutos: un nonce compartido por miles de visitas
//                         deja de ser impredecible, un hash sigue autorizando
//                         exactamente ese contenido y nada más.
//   frame-ancestors / X-Frame-Options — que nadie la meta en un iframe para
//                         disfrazarla de otra cosa; el link se lo mandamos a los
//                         clientes del negocio.
//   base-uri / form-action 'none' — no hay <base> ni formularios, y sin esto un
//                         <base> inyectado repuntaría los links relativos.
//
// Los <a> a sitios externos son NAVEGACIÓN, no subrecurso: ninguna directiva de
// fetch los alcanza. Por eso el arreglo de los href es el que protege ahí, y la
// CSP es la segunda línea, no la primera.
function buildCsp(scriptSrc) {
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    'img-src data:',
    `script-src ${scriptSrc}`,
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** CSP de las páginas sin JSON-LD (404, 503): ningún script, de ningún tipo. */
const CSP = buildCsp("'none'");

/** `'sha256-…'` del contenido EXACTO del bloque JSON-LD que se va a emitir. */
function jsonLdHash(jsonLd) {
  return `'sha256-${createHash('sha256').update(jsonLd, 'utf8').digest('base64')}'`;
}

/**
 * @param {object} res
 * @param {string|null} jsonLd contenido literal del bloque JSON-LD, si la
 *   respuesta lo lleva. Se vuelve a llamar sobre la misma `res` en el camino de
 *   la página de negocio: `setHeader` pisa el valor anterior.
 */
function setSecurityHeaders(res, jsonLd = null) {
  res.setHeader('Content-Security-Policy', jsonLd ? buildCsp(jsonLdHash(jsonLd)) : CSP);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // La página enlaza al sitio del negocio: no hace falta contarle el path
  // completo desde el que salió el clic.
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

/**
 * Arma la página de un negocio SIN tocar `res`. Todo lo que puede explotar
 * —construir el JSON-LD, renderizar el HTML— ocurre acá, ANTES de escribir un
 * solo header: si falla, la respuesta sigue limpia y el que llama decide qué
 * mandar. Antes el render se evaluaba como argumento de `.send()`, después de
 * `res.status(200)`, así que un dato raro dejaba la respuesta a medio armar.
 *
 * El bloque JSON-LD se construye UNA vez y la misma cadena va al HTML y al hash
 * de la CSP — si se construyera dos veces bastaría un espacio de diferencia para
 * que el hash no cierre.
 */
function buildBusinessPage(page, url) {
  const jsonLd = buildJsonLd(page, url);
  return { jsonLd, html: renderBusiness(page, url, jsonLd) };
}

/** Manda una página ya armada. No puede fallar por los datos del negocio. */
function sendBuilt(res, built, cacheControl) {
  setSecurityHeaders(res, built.jsonLd);
  res.setHeader('Cache-Control', cacheControl);
  return res.status(200).send(built.html);
}

/** Única salida de una página de negocio: armar y mandar. */
function sendBusiness(res, page, url, cacheControl) {
  return sendBuilt(res, buildBusinessPage(page, url), cacheControl);
}

// ── Consultas nuevas al motor, por visitante ─────────────────────────────────
//
// El motor frena a 60 por minuto y por IP, y para él todas las visitas de este sitio son la IP de salida de
// Vercel: un barrido de rutas inventadas le gasta el cupo a las páginas reales. Se corta acá, en memoria y por
// instancia, sólo a quien pide muchas direcciones NUEVAS seguidas.
const CONSULTAS_MAX = 20;
const CONSULTAS_VENTANA_MS = 60 * 1000;
const CONSULTAS_MAX_IPS = 5000;
const consultas = new Map(); // ip -> { at, n }

/** ¿Este visitante puede hacerle otra consulta al motor? Sin IP conocida no se frena a nadie. */
function puedeConsultar(req, now) {
  const ip = String(req?.headers?.['x-real-ip'] || '').trim();
  if (!ip) return true;
  const hit = cacheGet(consultas, ip, CONSULTAS_VENTANA_MS, now);
  if (hit) { hit.n += 1; return hit.n <= CONSULTAS_MAX; }
  cacheSet(consultas, ip, { at: now, n: 1 }, CONSULTAS_MAX_IPS, CONSULTAS_VENTANA_MS, now);
  return true;
}

// ── Errores propios y logging (H1) ───────────────────────────────────────────
//
// Antes TODO fallo —motor caído, motor con otro contrato, bug de render— caía en
// el mismo `catch` vacío: cero líneas en los logs de Vercel y tres causas
// distintas disfrazadas de la misma respuesta. Acá se separan, porque se
// arreglan distinto: el motor caído se espera y pasa, un cambio de contrato hay
// que ir a mirarlo, y un render roto es un bug nuestro.

/**
 * El motor contestó algo que no es suyo: un 200 sin `{ ok, page }` (o con una página sin nombre), o un 404
 * que no trae su `not_found`.
 *
 * Se distingue de un 404 A PROPÓSITO. Un 404 es información sobre el negocio
 * ("no existe" / "no está publicada"); un body que no entendemos no dice nada
 * sobre el negocio, dice que dejamos de entendernos con el motor. Tratarlo como
 * 404 —lo que se hacía— publicaba "acá no hay nada" sobre un negocio que existe
 * y, peor, pisaba en la caché la última copia buena que teníamos de él.
 */
class EngineShapeError extends Error {
  constructor(status) {
    super(`el motor contestó ${status} con un body que no es el suyo`);
    this.name = 'EngineShapeError';
  }
}

/**
 * Una línea JSON por fallo, a stderr, que es lo que indexan los logs de Vercel.
 *
 * NUNCA se loguea el body del motor ni el objeto `page`: ahí viven el teléfono,
 * la dirección y el WhatsApp del negocio. El `slug` SÍ, porque es el segmento
 * público de la URL (`^[a-z0-9-]{3,60}$`, ya validado cuando se llega acá) y sin
 * él un error en el log no dice QUÉ negocio se cayó, que es exactamente lo que
 * hace falta saber para arreglarlo.
 */
function logFailure(fields) {
  try {
    console.error(JSON.stringify({ evt: 'vos-web.page.fail', ...fields }));
  } catch {
    // Un fallo al loguear jamás puede tumbar la respuesta del visitante.
  }
}

/** Nombre y mensaje del error, recortados. Sin stack y sin datos del tenant. */
function describeError(err) {
  if (!(err instanceof Error)) return { err: 'NonError', msg: String(err ?? '').slice(0, 200) };
  return { err: err.name || 'Error', msg: String(err.message ?? '').slice(0, 200) };
}

/**
 * Falla de RENDER: el motor contestó bien y nosotros no supimos dibujar esos
 * datos. Es un bug nuestro, así que sale 500 —y no el 503 de "motor caído", que
 * sería mentira y mandaría a mirar el lugar equivocado— y queda registrado.
 *
 * Lo importante es que NO escape como excepción: fuera del `try` del handler,
 * una excepción es un 500 genérico de Vercel sin una sola línea que diga qué
 * negocio ni por qué.
 */
function sendRenderFailure(res, slug, err, step) {
  logFailure({ step, slug, served: '500', ...describeError(err) });
  // CSP estricta acá, sin depender de por qué camino se llegó.
  setSecurityHeaders(res);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(500).send(renderUnavailable());
}

async function fetchPage(slug) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const r = await fetch(`${ENGINE}/api/public/page/${encodeURIComponent(slug)}`, { signal: ctrl.signal });
    // Sólo el motor sabe decir «no existe», y lo dice con su JSON. Un 404 del host (servicio suspendido, URL
    // mal cargada) no dice nada del negocio: es una falla, y la copia de rescate se queda donde está.
    if (r.status === 404) {
      const e = await r.json().catch(() => null);
      if (e?.ok === false && e.error === 'not_found') return { status: 404 };
      throw new EngineShapeError(404);
    }
    if (!r.ok) throw new Error(`engine ${r.status}`);
    const body = await r.json();
    // Un body inesperado NO es un 404: se trata como falla del motor, así entra
    // en juego el rescate stale y la copia buena no se toca. Ver EngineShapeError.
    if (body?.ok !== true || typeof body.page?.name !== 'string' || !body.page.name.trim()) throw new EngineShapeError(200);
    return { status: 200, page: body.page, publishedAt: body.published_at ?? null };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async (req, res) => {
  const raw = String((req.query && req.query.slug) || '').toLowerCase();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  // En TODAS las respuestas de esta función, incluidas la de 404 y la de 503:
  // son la misma superficie HTML y el mismo origen.
  setSecurityHeaders(res);

  // Slug inválido o reservado ≡ inexistente: misma página, sin tocar el motor.
  if (!/^[a-z0-9-]{3,60}$/.test(raw) || RESERVED_SLUGS.has(raw)) {
    res.setHeader('Cache-Control', 'public, s-maxage=300');
    return res.status(404).send(renderNotFound());
  }

  const url = `https://vos.chat/${raw}`;
  const now = Date.now();
  // Copia de rescate: la que todavia sirve para salvar a este negocio si el
  // motor se cae (hasta 24 h). Si esta FRESCA se usa directo; si no, se guarda
  // para el `catch`. Mas vieja que eso ya no sirve y `cacheGet` la descarta.
  const rescate = cacheGet(okCache, raw, STALE_RESCUE_MS, now);

  // Frescura en memoria (instancia caliente): ni motor ni CDN.
  if (rescate && now - rescate.at < TTL_OK_MS) {
    try {
      // El CDN la guarda sólo lo que le queda de fresca: si no, una despublicada seguiría visible el doble.
      const restaS = Math.max(1, Math.ceil((rescate.at + TTL_OK_MS - now) / 1000));
      return sendBusiness(res, rescate.page, url, `public, s-maxage=${restaS}`);
    } catch (err) {
      // Estructuralmente no debería pasar: al Map sólo entran páginas que YA se
      // renderizaron bien una vez (más abajo). Si igual ocurre, la entrada se
      // descarta para que la próxima visita vuelva a preguntarle al motor en vez
      // de repetir el mismo 500 durante los 5 minutos del TTL.
      okCache.delete(raw);
      return sendRenderFailure(res, raw, err, 'render_cached');
    }
  }

  // 404 fresco: el motor ya dijo que no existe hace menos de un minuto.
  if (cacheGet(missCache, raw, TTL_MISS_MS, now)) {
    res.setHeader('Cache-Control', 'public, s-maxage=60');
    return res.status(404).send(renderNotFound());
  }

  // 429 y no 404: no le preguntamos al motor, así que no sabemos si el negocio existe, y un buscador que lee
  // 404 saca la página del índice.
  if (!rescate && !puedeConsultar(req, now)) {
    res.setHeader('Retry-After', '60');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(429).send(renderUnavailable());
  }

  let fetched;
  try {
    fetched = await fetchPage(raw);
  } catch (err) {
    // Motor caído, lento, o hablando otro contrato. En NINGUNO de esos casos se
    // toca el Map: la copia vieja es exactamente lo que salva a este negocio, y
    // pisarla con el resultado de un fallo es perder la red justo cuando se cae.
    const step = err instanceof EngineShapeError ? 'engine_shape' : 'engine_fetch';
    if (rescate) {
      // Copia vieja (hasta 24 h) antes que un error: los datos de un negocio
      // cambian poco y el link lo abre un cliente final.
      logFailure({ step, slug: raw, served: 'stale', stale_age_s: Math.round((now - rescate.at) / 1000), ...describeError(err) });
      try {
        return sendBusiness(res, rescate.page, url, 'public, s-maxage=60');
      } catch (renderErr) {
        return sendRenderFailure(res, raw, renderErr, 'render_stale');
      }
    }
    logFailure({ step, slug: raw, served: '503', ...describeError(err) });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).send(renderUnavailable());
  }

  if (fetched.status !== 200) {
    // 404 REAL del motor: no existe o no está publicada. Acá sí se pisa la copia
    // de rescate, y debe pisarse — si el dueño despublicó, seguir sirviendo la
    // copia vieja cuando el motor se caiga sería volver a publicar lo que pidió
    // bajar. Caché corta: si publica recién, lo ve en ~1 min.
    okCache.delete(raw);
    cacheSet(missCache, raw, { at: now }, MISS_MAX, TTL_MISS_MS, now);
    res.setHeader('Cache-Control', 'public, s-maxage=60');
    return res.status(404).send(renderNotFound());
  }

  // Se RENDERIZA ANTES DE CACHEAR. Si entrara al Map una página que explota al
  // dibujarse, reemplazaría a la copia buena anterior Y la visita siguiente
  // —que sale por el camino de caché, sin volver a preguntarle al motor—
  // heredaría el mismo 500 sin forma de recuperarse sola.
  let built;
  try {
    built = buildBusinessPage(fetched.page, url);
  } catch (err) {
    return sendRenderFailure(res, raw, err, 'render');
  }
  missCache.delete(raw);
  cacheSet(okCache, raw, { at: now, page: fetched.page, publishedAt: fetched.publishedAt }, OK_MAX, STALE_RESCUE_MS, now);
  return sendBuilt(res, built, 'public, s-maxage=300, stale-while-revalidate=60');
};

// Para `test/page.test.mjs`, que corre con node pelado. Se cuelgan como
// propiedades del handler para que `module.exports` siga siendo la función que
// Vercel espera, y para no partir el archivo en módulos que el bundler tenga que
// rastrear. No las use nadie más.
module.exports.__internals = {
  safeHref, renderBusiness, setSecurityHeaders, sendBusiness, buildBusinessPage, buildJsonLd, buildCsp, jsonLdHash,
  SCHEMES_WEBSITE, SCHEMES_MACHINE, SCHEMES_TEL, CSP, EngineShapeError, RESERVED_SLUGS,
  okCache, missCache, cacheGet, cacheSet, OK_MAX, MISS_MAX,
};
