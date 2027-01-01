/**
 * Verificación de `api/page.js` y de la configuración del sitio: allowlist de
 * esquemas en los href, manejo de errores del handler, ruteo y los headers de
 * seguridad, tanto los de la respuesta de la función como los de vercel.json.
 *
 * El repo no tiene infraestructura de tests ni dependencias: esto corre con node
 * pelado, sin dependencias y sin instalar nada.
 *
 *   node test/page.test.mjs
 *
 * Sale con código 1 si algo falla. La corre .github/workflows/pruebas.yml.
 */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Los artículos que genera build.mjs, por su path (sin la barra).
const ARTICULOS = readdirSync(join(ROOT, 'src/articulos')).filter((f) => f.endsWith('.html')).sort()
  .map((f) => readFileSync(join(ROOT, 'src/articulos', f), 'utf8').match(/^path: \/(.+)$/m)[1].trim());
// La home en otros idiomas (build.mjs, desde src/i18n.json).
const IDIOMAS = ['en', 'pt'];
const { __internals } = require(join(ROOT, 'api', 'page.js'));
const { safeHref, renderBusiness, setSecurityHeaders, sendBusiness, buildJsonLd, jsonLdHash, SCHEMES_WEBSITE, SCHEMES_MACHINE, SCHEMES_TEL, CSP } = __internals;

let passed = 0;
let failed = 0;
function check(cond, label) {
  if (cond) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label}`); }
}
function section(label) {
  console.log('');
  console.log('═'.repeat(70));
  console.log(`  ${label}`);
  console.log('═'.repeat(70));
}

const URL_BASE = 'https://vos.chat/mi-negocio';
const TTL_MISS = 60 * 1000; // TTL_MISS_MS de api/page.js
const basePage = (over = {}) => ({
  name: 'Café Luna',
  category: 'Cafetería',
  wa_link: 'https://wa.me/5491155554444',
  catalog: [{ name: 'Flat white', price: '$3.500' }],
  contact: { address: 'Av. Siempreviva 742' },
  ...over,
});

/** Todos los href que la página termina emitiendo. */
function hrefsOf(html) {
  return [...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].map((m) => m[1]);
}

// ══════════════════════════════════════════════════════════════
section('ALLOWLIST · safeHref() acepta sólo esquemas conocidos');
// ══════════════════════════════════════════════════════════════
// La familia entera de bypasses de un filtro por string: mayúsculas, espacio
// adelante, tab y salto de línea EN EL MEDIO del esquema. El parser nativo las
// normaliza todas a `javascript:` — por eso preguntarle a él no tiene esa clase
// de agujero, y por eso esto es allowlist y no blocklist.
const EJECUTABLES = [
  ['javascript:alert(1)', 'javascript: pelado'],
  ['JaVaScRiPt:alert(1)', 'mayúsculas mezcladas'],
  [' javascript:alert(1)', 'espacio adelante'],
  ['java\nscript:alert(1)', 'salto de línea en el medio del esquema'],
  ['jav\tascript:alert(1)', 'tab en el medio del esquema'],
  ['\u0000javascript:alert(1)', 'byte nulo adelante'],
  ['data:text/html,<script>alert(1)</script>', 'data: con HTML'],
  ['vbscript:msgbox(1)', 'vbscript:'],
  ['blob:https://vos.chat/abc', 'blob:'],
  ['file:///etc/passwd', 'file:'],
];
for (const [value, label] of EJECUTABLES) {
  check(safeHref(value, SCHEMES_WEBSITE) === null, `${label} → descartado`);
}

const NO_URL = [
  ['misitio.com.ar', 'sin esquema (sería un link relativo a vos.chat)'],
  ['//evil.com', 'protocol-relative'],
  ['/otro-negocio', 'path relativo'],
  ['', 'vacío'],
  ['   ', 'sólo espacios'],
  [null, 'null'],
  [undefined, 'undefined'],
  [{ toString: () => 'https://a.com' }, 'objeto (no string)'],
  [12345, 'número'],
];
for (const [value, label] of NO_URL) {
  check(safeHref(value, SCHEMES_WEBSITE) === null, `${label} → descartado`);
}

check(safeHref('https://misitio.com.ar', SCHEMES_WEBSITE) === 'https://misitio.com.ar/', 'https normal → aceptado');
check(safeHref('http://misitio.com.ar', SCHEMES_WEBSITE) === 'http://misitio.com.ar/', 'http aceptado SOLO para el sitio que tipea el dueño');
check(safeHref('http://misitio.com.ar', SCHEMES_MACHINE) === null, 'http rechazado en los links que arma una máquina');
check(safeHref('https://maps.google.com/?cid=1', SCHEMES_MACHINE) === 'https://maps.google.com/?cid=1', 'https aceptado para maps/wa_link');
check(safeHref('tel:+5491155554444', SCHEMES_TEL) === 'tel:+5491155554444', 'tel: aceptado donde corresponde');
check(safeHref('tel:+5491155554444', SCHEMES_WEBSITE) === null, 'tel: NO se cuela como sitio web');
check(safeHref('https://a.com', SCHEMES_TEL) === null, 'https NO se cuela como teléfono');
check(safeHref('HTTPS://MiSitio.com.AR/Ruta', SCHEMES_WEBSITE) === 'https://misitio.com.ar/Ruta',
  'se devuelve la serialización canónica del parser, no la cadena original');

// ══════════════════════════════════════════════════════════════
section('RENDER · un valor descartado no produce NINGÚN <a>');
// ══════════════════════════════════════════════════════════════
{
  const html = renderBusiness(basePage({ contact: { address: 'Av. Siempreviva 742', website: 'javascript:alert(document.domain)' } }), URL_BASE);
  check(!hrefsOf(html).some((h) => /javascript:/i.test(h)), 'website con javascript: → no queda NINGÚN href con ese esquema');
  check(!html.includes('<a href="javascript'), 'y no hay ningún <a> con el payload');
  check(!/href="#"/.test(html) && !/href=""/.test(html), 'tampoco se degrada a href="#" ni a href vacío');
  check(html.includes('Av. Siempreviva 742'), 'el resto de la página se renderiza igual');
}
{
  const html = renderBusiness(basePage({ contact: { address: 'Calle 1', maps_uri: 'javascript:alert(1)' } }), URL_BASE);
  check(!hrefsOf(html).some((h) => /javascript:/i.test(h)), 'maps_uri con javascript: → descartado');
  check(html.includes('Calle 1') && !html.includes('Cómo llegar'), 'la dirección se muestra, sin el link "Cómo llegar"');
}
{
  const html = renderBusiness(basePage({ wa_link: 'javascript:alert(1)' }), URL_BASE);
  check(!hrefsOf(html).some((h) => /javascript:/i.test(h)), 'wa_link con javascript: → descartado');
  check(!/<a class="wa-btn"/.test(html), 'sin link válido no hay botón de WhatsApp (mejor sin botón que con uno que lleva a cualquier lado)');
}

// ══════════════════════════════════════════════════════════════
section('RENDER · las URLs legítimas se siguen renderizando');
// ══════════════════════════════════════════════════════════════
{
  const page = basePage({
    contact: {
      address: 'Av. Siempreviva 742',
      maps_uri: 'https://maps.google.com/?cid=123',
      website: 'https://cafeluna.com.ar',
      phone: '+54 9 11 5555-4444',
      instagram: '@cafeluna',
      hours: ['Lun a Vie 8 a 20'],
    },
  });
  const html = renderBusiness(page, URL_BASE);
  const hrefs = hrefsOf(html);
  check(hrefs.includes('https://maps.google.com/?cid=123'), 'maps_uri https → link presente');
  check(hrefs.includes('https://cafeluna.com.ar/'), 'website https → link presente');
  check(hrefs.includes('tel:+5491155554444'), 'teléfono → link tel: con los dígitos');
  check(hrefs.includes('https://instagram.com/cafeluna'), 'instagram → link al handle');
  check(hrefs.includes('https://wa.me/5491155554444'), 'wa_link → botón de WhatsApp presente');
  check(html.includes('cafeluna.com.ar<'), 'el texto visible del sitio sigue sin el esquema, como antes');
  check(html.includes('Lun a Vie 8 a 20') && html.includes('Flat white'), 'horarios y catálogo intactos');
  check(hrefs.every((h) => /^(https?:|tel:)/.test(h)), 'TODOS los href de la página son de un esquema permitido');
}
{
  // http: sólo donde lo tipea una persona.
  const html = renderBusiness(basePage({ contact: { website: 'http://viejositio.com.ar' } }), URL_BASE);
  check(hrefsOf(html).includes('http://viejositio.com.ar/'), 'un sitio http del dueño se sigue enlazando');
}
{
  // Casos borde que antes producían un link muerto.
  const html = renderBusiness(basePage({ contact: { phone: 'llamanos', instagram: '@no es un handle' } }), URL_BASE);
  check(!hrefsOf(html).some((h) => h.startsWith('tel:')), 'un teléfono sin dígitos no genera href="tel:"');
  check(html.includes('llamanos'), 'pero el dato se sigue mostrando como texto');
  check(!hrefsOf(html).some((h) => h.includes('instagram.com')), 'un handle de instagram inválido no genera link muerto');
}

// ══════════════════════════════════════════════════════════════
section('ESCAPADO · lo que escribe el dueño nunca es HTML');
// ══════════════════════════════════════════════════════════════
{
  const MALO = '<b>"x"</b>';
  const ESCAPADO = '&lt;b&gt;&quot;x&quot;&lt;/b&gt;';
  const html = renderBusiness(basePage({
    name: MALO, category: MALO, catalog: [{ name: MALO, price: MALO }],
    contact: { address: MALO, hours: [MALO], instagram: MALO, phone: MALO, email: MALO, website: MALO },
  }), URL_BASE, '{}');
  check(!html.includes('<b>') && !html.includes('"x"'), 'ningún campo hostil llega como etiqueta ni corta un atributo');
  for (const [campo, re] of [
    ['nombre', /<h1[^>]*>([^\n]*?)<\/h1>/], ['título', /<title>([^\n]*?)<\/title>/], ['rubro', /<p class="rubro">([^\n]*?)<\/p>/],
    ['precio', /<span class="p">([^\n]*?)<\/span>/],
  ]) check((html.match(re)?.[1] || '').includes(ESCAPADO), `${campo}: sale escapado, no borrado`);
  const ld = buildJsonLd(basePage({ name: '</script><script>alert(1)</script>' }), URL_BASE);
  check(!ld.includes('<') && JSON.parse(ld).name.startsWith('</script>'), 'el JSON-LD no puede cerrar su propio <script>, y sigue diciendo lo mismo');
}

// ══════════════════════════════════════════════════════════════
section('HEADERS · seguridad en la respuesta');
// ══════════════════════════════════════════════════════════════
{
  const headers = {};
  setSecurityHeaders({ setHeader: (k, v) => { headers[k] = v; } });
  check(headers['X-Frame-Options'] === 'DENY', 'X-Frame-Options: DENY');
  check(headers['X-Content-Type-Options'] === 'nosniff', 'X-Content-Type-Options: nosniff');
  check(typeof headers['Content-Security-Policy'] === 'string', 'Content-Security-Policy presente');
  check(headers['Referrer-Policy'] === 'strict-origin-when-cross-origin', 'Referrer-Policy');

  check(CSP.includes("default-src 'none'"), 'CSP arranca cerrada: default-src none');
  check(CSP.includes("script-src 'none'"), 'CSP base (404/503): script-src none — la página no corre JavaScript');
  check(CSP.includes("frame-ancestors 'none'"), 'frame-ancestors none');
  // Lo que la página REALMENTE usa hoy tiene que estar permitido, o la rompemos.
  check(CSP.includes("font-src 'self'") && !CSP.includes('https://'), 'las tipografías son nuestras: ningún host de afuera permitido');
  check(CSP.includes('img-src data:'), 'el favicon data: está permitido');
  check(CSP.includes("style-src 'unsafe-inline'"), 'el <style> inline está permitido');
}
{
  // La página de un negocio no baja nada de afuera: ni hojas ni tipografías.
  const html = renderBusiness(basePage(), URL_BASE);
  const baja = [...html.matchAll(/<link[^>]+rel="(?:stylesheet|preload|preconnect)"[^>]*href="([^"]+)"|url\(([^)]+)\)/g)].map((m) => m[1] || m[2]);
  check(baja.length === 3 && baja.every((u) => existsSync(join(ROOT, u))), `todo lo que pide existe en este repo (${baja.join(', ')})`);
}

// ══════════════════════════════════════════════════════════════
section('CSP · el hash del JSON-LD corresponde al bloque emitido');
// ══════════════════════════════════════════════════════════════
{
  // Si el HTML y el header se construyeran por separado, bastaría un espacio de
  // diferencia para que el hash no cierre y el bloque quedara sin autorizar.
  // Esto verifica que salen de la MISMA cadena.
  const headers = {};
  let body = '';
  const res = {
    setHeader: (k, v) => { headers[k] = v; },
    status() { return this; },
    send(html) { body = html; },
  };
  sendBusiness(res, basePage(), URL_BASE, 'public, s-maxage=300');

  const emitido = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(body)?.[1];
  check(typeof emitido === 'string' && emitido.length > 0, 'la página emite un bloque JSON-LD');
  check(JSON.parse(emitido.replace(/\\u003c/g, '<')).name === 'Café Luna', 'y es JSON válido con los datos del negocio');
  const esperado = jsonLdHash(emitido);
  check(headers['Content-Security-Policy'].includes(`script-src ${esperado}`),
    'la CSP autoriza EXACTAMENTE ese bloque por su hash sha256');
  check(!headers['Content-Security-Policy'].includes("script-src 'none'"), 'y no quedó el script-src none del caso sin JSON-LD');
  check(!headers['Content-Security-Policy'].includes("'unsafe-inline'; script") && !/script-src[^;]*unsafe-inline/.test(headers['Content-Security-Policy']),
    'ningún unsafe-inline en script-src');
  check(headers['Cache-Control'] === 'public, s-maxage=300', 'el Cache-Control del llamador se respeta');
  check(headers['X-Frame-Options'] === 'DENY', 'los headers de seguridad también van en esta salida');
}

// ══════════════════════════════════════════════════════════════
section('JSON-LD · pasa por la MISMA allowlist que el HTML (H5)');
// ══════════════════════════════════════════════════════════════
// `sameAs` emitia `website` y `maps_uri` CRUDOS, esquivando M-03. Inerte como
// XSS, pero le entregaba a Google URLs que el propio HTML descarta por
// invalidas. La regla que se verifica es: nada en `sameAs` que no aparezca
// tambien como href de la pagina.
{
  const hostiles = {
    address: 'Av. Siempreviva 742',
    website: 'misitio.com.ar',                 // relativo: apuntaria a vos.chat
    maps_uri: 'javascript:alert(document.domain)',
  };
  const page = basePage({ contact: hostiles });
  const ld = JSON.parse(buildJsonLd(page, URL_BASE).replace(/\\u003c/g, '<'));
  check(ld.sameAs === undefined, 'website relativo + maps_uri javascript: → no queda NINGÚN sameAs');

  const html = renderBusiness(page, URL_BASE);
  check(!/javascript:/i.test(JSON.stringify(ld)), 'ningún javascript: en el bloque de datos estructurados');
  check(!hrefsOf(html).some((h) => /javascript:/i.test(h)), 'y tampoco en el HTML, como ya era');

  // La regla, escrita como test: sameAs ⊆ href de la página.
  // Con direccion: el link "Como llegar" solo se renderiza si hay `address`,
  // asi que sin ella el maps_uri valido estaria en sameAs y no en ningun href
  // — asimetria real de la pagina, no del filtro.
  const ok = basePage({
    contact: { address: 'Av. Siempreviva 742', website: 'HTTPS://MiSitio.com.AR/Ruta', maps_uri: 'https://maps.google.com/?cid=123' },
  });
  const ldOk = JSON.parse(buildJsonLd(ok, URL_BASE).replace(/\\u003c/g, '<'));
  const hrefsOk = hrefsOf(renderBusiness(ok, URL_BASE));
  check(ldOk.sameAs.length === 2, 'las URLs legítimas sí siguen en sameAs');
  check(ldOk.sameAs.every((u) => hrefsOk.includes(u)),
    'y TODO sameAs aparece también como href: misma cadena, misma serialización canónica');
  check(ldOk.sameAs.includes('https://misitio.com.ar/Ruta'),
    'se emite lo que leyó el parser, no lo que tipeó el dueño (mayúsculas normalizadas)');

  // http: es válido donde lo tipea una persona, y sólo ahí.
  const mixto = basePage({ contact: { website: 'http://viejositio.com.ar', maps_uri: 'http://maps.google.com/?cid=1' } });
  const ldMixto = JSON.parse(buildJsonLd(mixto, URL_BASE).replace(/\\u003c/g, '<'));
  check(ldMixto.sameAs.length === 1 && ldMixto.sameAs[0] === 'http://viejositio.com.ar/',
    'sameAs respeta los Sets distintos: http para el sitio del dueño, no para el link que arma una máquina');
}

// ══════════════════════════════════════════════════════════════
section('HANDLER · manejo de errores (H1)');
// ══════════════════════════════════════════════════════════════
// El handler exportado no se probaba: ni la caché, ni el 404/503, ni la forma
// del body del motor — exactamente donde vivía H1. Se prueba SIN RED: el motor
// es un `fetch` stubbeado y el reloj se controla con `Date.now`, así esto sigue
// corriendo con node pelado y sin levantar nada.
{
  const handler = require(join(ROOT, 'api', 'page.js'));
  const { okCache, missCache } = __internals;

  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  const realErr = console.error;

  /** Una `res` con la misma superficie que usa el handler. */
  function fakeRes() {
    return {
      headers: {}, code: null, body: '',
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.code = c; return this; },
      send(html) { this.body = html; return this; },
    };
  }

  /** Corre el handler con un motor falso, un reloj fijo y los logs capturados. */
  async function call(slug, fetchImpl, at) {
    const logs = [];
    globalThis.fetch = fetchImpl;
    Date.now = () => at;
    console.error = (line) => logs.push(String(line));
    const res = fakeRes();
    let threw = null;
    try { await handler({ query: { slug } }, res); } catch (e) { threw = e; }
    console.error = realErr;
    Date.now = realNow;
    globalThis.fetch = realFetch;
    return { res, logs, threw, log: logs.length === 1 ? JSON.parse(logs[0]) : null };
  }

  const motorOk = (page) => async () => ({ status: 200, ok: true, json: async () => ({ ok: true, page }) });
  const motorBody = (body) => async () => ({ status: 200, ok: true, json: async () => body });
  const motorCaido = async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:9'); };
  const motor404 = async () => ({ status: 404, ok: false, json: async () => ({ ok: false, error: 'not_found' }) });

  const T0 = 1700000000000;
  const MIN = 60 * 1000;
  const PAGINA = { name: 'Café Luna', wa_link: 'https://wa.me/5491155554444', catalog: [{ name: 'Flat white' }] };

  // ── Un 200 con otra forma NO es un 404, y no pisa la copia de rescate ──────
  {
    let r = await call('negocio-a', motorOk(PAGINA), T0);
    check(r.res.code === 200, 'setup · el motor contesta bien y la página sale 200');

    r = await call('negocio-a', motorBody({}), T0 + 6 * MIN);
    check(r.res.code !== 404, 'body inesperado → NO se responde 404 (antes: "Acá no hay nada" sobre un negocio que existe)');
    check(r.res.code === 200, 'se sirve la copia de rescate en su lugar');
    check(okCache.get('negocio-a') && okCache.get('negocio-a').at === T0,
      'y la copia de rescate queda INTACTA — el fallo no la pisa');
    check(r.log && r.log.step === 'engine_shape', 'queda logueado, y distingue "cambió el contrato" de "se cayó"');
    check(r.log && r.log.served === 'stale', 'el log dice qué se terminó sirviendo');

    r = await call('negocio-a', motorCaido, T0 + 7 * MIN);
    check(r.res.code === 200, 'y si DESPUÉS se cae el motor, el rescate sigue existiendo (antes: 503, la copia ya estaba pisada)');
    check(r.log && r.log.step === 'engine_fetch', 'la caída se loguea como otro paso distinto');
  }

  // ── Un 404 REAL sí reemplaza la copia: despublicar tiene que funcionar ─────
  {
    let r = await call('negocio-b', motorOk(PAGINA), T0);
    check(r.res.code === 200, 'setup · negocio publicado');

    r = await call('negocio-b', motor404, T0 + 6 * MIN);
    check(r.res.code === 404, 'un 404 real del motor sí responde 404');
    check(!okCache.has('negocio-b') && missCache.has('negocio-b'),
      'y sí borra la copia de rescate (asimetría deliberada con el caso de arriba)');

    r = await call('negocio-b', motorCaido, T0 + 8 * MIN);
    check(r.res.code === 503, 'con el motor caído, una página despublicada NO reaparece desde la caché');
  }

  // ── Render roto: 500 controlado en AMBAS visitas, y sin envenenar el Map ───
  {
    const ROTA = { name: 'X', wa_link: 'https://wa.me/5491155554444', catalog: [null] };

    let r = await call('negocio-c', motorOk(ROTA), T0);
    check(r.threw === null, '1ª visita · un render que explota NO escapa como excepción');
    check(r.res.code === 500, 'sale 500 controlado, no el 503 de "motor caído" (que mandaría a mirar el lugar equivocado)');
    check(r.res.headers['Cache-Control'] === 'no-store', 'y no se cachea');
    check(/script-src 'none'/.test(r.res.headers['Content-Security-Policy']), 'con la CSP estricta, sin el hash de un JSON-LD que no se emitió');
    check(r.log && r.log.step === 'render', 'logueado como fallo de render');
    check(!okCache.has('negocio-c'), 'la página que no se puede dibujar NO entra al Map');

    r = await call('negocio-c', motorOk(ROTA), T0 + 1000);
    check(r.threw === null && r.res.code === 500,
      '2ª visita · también 500 controlado (antes: excepción no manejada fuera del try → 500 genérico de Vercel, cero logs)');
  }

  // ── Todo fallo deja traza, y ninguna traza lleva datos del negocio ─────────
  {
    let r = await call('negocio-d', motorCaido, T0);
    check(r.res.code === 503, 'motor caído sin copia previa → 503');
    check(r.logs.length === 1, 'y queda UNA línea en el log (antes: cero, el catch era mudo)');
    check(r.log.slug === 'negocio-d' && r.log.step === 'engine_fetch' && r.log.served === '503',
      'con el slug, el paso que falló y qué se sirvió');
    check(Object.keys(r.log).sort().join(',') === 'err,evt,msg,served,slug,step',
      'exactamente esos campos: ni stack, ni body del motor, ni objeto page');

    const CON_PII = {
      name: 'Café Luna', wa_link: 'https://wa.me/5491155554444',
      contact: { phone: '+54 9 11 5555-4444', address: 'Av. Siempreviva 742' },
      catalog: [null],
    };
    r = await call('negocio-e', motorOk(CON_PII), T0);
    const todo = r.logs.join('\n');
    check(r.res.code === 500, 'setup · esa página explota al renderizar');
    check(!/5555-4444/.test(todo) && !/Siempreviva/.test(todo) && !/Café Luna/.test(todo),
      'NINGÚN dato del negocio (teléfono, dirección, nombre) aparece en el log');
    check(/negocio-e/.test(todo), 'pero el slug sí: es público y sin él no se sabe qué negocio se cayó');

    r = await call('negocio-f', motorOk(PAGINA), T0);
    check(r.res.code === 200 && r.logs.length === 0, 'el camino feliz no ensucia los logs');
  }
}

// ══════════════════════════════════════════════════════════════
section('RUTEO · el motor no recibe consultas por paths de vos.chat (H3)');
// ══════════════════════════════════════════════════════════════
// El catch-all `/:pageSlug` manda a esta función CUALQUIER URL de un segmento.
// `/privacidad` y `/terminos` terminaban preguntándole al motor por un tenant
// llamado "privacidad", y publicando "Acá no hay nada" en la página de política
// de privacidad — la misma URL que se carga en el App Review de Meta.
{
  const handler = require(join(ROOT, 'api', 'page.js'));
  const { RESERVED_SLUGS } = __internals;
  const realFetch = globalThis.fetch;

  /** Devuelve las URLs que el handler le pidió al motor, si pidió alguna. */
  async function consultasAlMotor(slug) {
    const urls = [];
    globalThis.fetch = async (u) => { urls.push(String(u)); return { status: 404, ok: false, json: async () => ({ ok: false, error: 'not_found' }) }; };
    const res = { headers: {}, code: null, body: '', setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, send(b) { this.body = b; return this; } };
    await handler({ query: { slug } }, res);
    globalThis.fetch = realFetch;
    return { urls, res };
  }

  for (const slug of ['privacidad', 'terminos', 'index', 'videos', 'api', ...IDIOMAS, ...ARTICULOS]) {
    const { urls, res } = await consultasAlMotor(slug);
    check(urls.length === 0, `/${slug} → el motor NO recibe ninguna consulta (antes: sí, por "${slug}")`);
    check(res.code === 404, `/${slug} → 404, no la página de un negocio con ese nombre`);
  }

  // Un slug real tiene que seguir llegando al motor: la lista no puede ser tan
  // amplia como para taparle la página a un negocio.
  const { urls } = await consultasAlMotor('cafe-luna');
  check(urls.length === 1 && urls[0].endsWith('/api/public/page/cafe-luna'),
    'un slug de negocio sigue llegando al motor igual que antes');

  const paginas = readdirSync(ROOT).filter((f) => f.endsWith('.html')).map((f) => f.replace('.html', ''));
  check(paginas.every((p) => RESERVED_SLUGS.has(p)), 'toda página .html del repo tiene su slug reservado');
  check(/vos-app\/src\/business-page\.js/.test(readFileSync(join(ROOT, 'README.md'), 'utf8')), 'y el README avisa que también hay que reservarlo en el motor');

  check(RESERVED_SLUGS.size === 5 + IDIOMAS.length + ARTICULOS.length, 'la lista reservada es SOLO lo que este repo ocupa de verdad (estáticas + artículos), no nombres por las dudas');

  // Los que llevan punto ya se rechazaban por el regex, sin tocar el motor.
  for (const slug of ['robots.txt', 'sitemap.xml', 'favicon.ico']) {
    const { urls, res } = await consultasAlMotor(slug);
    check(urls.length === 0 && res.code === 404, `/${slug} → 404 sin tocar el motor (lo rechaza el regex, ya era así)`);
  }
}

// ══════════════════════════════════════════════════════════════
section('RUTEO · vercel.json resuelve las estáticas antes del catch-all');
// ══════════════════════════════════════════════════════════════
{
  const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'));
  const rewrites = vercel.rewrites || [];
  // Sin esto `/en/`, `/privacidad/` y `/mi-negocio/` son un 404 pelado de Vercel.
  check(vercel.trailingSlash === false, 'una barra de más al final redirige a la dirección sin barra');
  const iCatchAll = rewrites.findIndex((r) => r.source === '/:pageSlug');
  check(iCatchAll !== -1, 'el catch-all de páginas de negocio sigue existiendo');

  for (const pagina of ['privacidad', 'terminos', ...ARTICULOS, ...IDIOMAS]) {
    const i = rewrites.findIndex((r) => r.source === `/${pagina}`);
    check(i !== -1, `/${pagina} tiene su propio rewrite`);
    check(i < iCatchAll, `y está ANTES del catch-all (si no, no sirve de nada)`);
    check(rewrites[i] && rewrites[i].destination === `/${pagina}.html`, `que apunta al archivo estático, no al motor`);
  }
  check(iCatchAll === rewrites.length - 1, 'el catch-all queda último, que es el único lugar donde puede estar');
}

// ══════════════════════════════════════════════════════════════
section('ESTÁTICAS · headers de seguridad (H4, la otra mitad de B-03)');
// ══════════════════════════════════════════════════════════════
// `index.html`, `privacidad.html` y `terminos.html` salían sin un solo header
// de seguridad: la función los ponía sólo para la página de negocio. La landing
// tiene un formulario con datos de personas y JavaScript inline.
{
  const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'));
  const reglas = vercel.headers || [];
  const valor = (regla, key) => (regla.headers.find((h) => h.key === key) || {}).value;

  check(reglas.length > 0, 'vercel.json tiene bloque headers (antes: ninguno)');

  // El ALCANCE es lo delicado: un `source` de `/(.*)` alcanzaría también a
  // /api/page, y su CSP fija pisaría la que la función construye con el hash
  // del bloque JSON-LD — o sea, rompería el structured data, que es la razón
  // por la que esa función existe. Por eso los sources se enumeran.
  const fuentes = reglas.map((r) => r.source).sort();
  check(!fuentes.some((f) => f === '/(.*)' || f === '/:path*' || f === '/(.*)?'),
    'ninguna regla usa un catch-all: no puede alcanzar a /api/page ni pisarle la CSP');
  const DOCS = '/(index.html|privacidad|privacidad.html|terminos|terminos.html' + [...ARTICULOS, ...IDIOMAS].map((a) => `|${a}|${a}.html`).join('') + ')';
  check(fuentes.join(' | ') === `/ | ${DOCS} | /fonts/(.*) | /videos/(.*)`,
    `los sources son exactamente los paths estáticos de este repo (${fuentes.join(' | ')})`);

  const documentos = reglas.filter((r) => valor(r, 'Content-Security-Policy'));
  check(documentos.length === 2, 'las dos reglas de documentos llevan CSP; las de /fonts/ y /videos/ no (no son documentos)');

  for (const r of reglas) {
    check(valor(r, 'X-Frame-Options') === 'DENY', `${r.source} · X-Frame-Options: DENY`);
    check(valor(r, 'X-Content-Type-Options') === 'nosniff', `${r.source} · X-Content-Type-Options: nosniff`);
    check(valor(r, 'Referrer-Policy') === 'strict-origin-when-cross-origin', `${r.source} · Referrer-Policy`);
  }

  const CSP_EST = valor(documentos[0], 'Content-Security-Policy');
  check(documentos.every((r) => valor(r, 'Content-Security-Policy') === CSP_EST),
    'las dos reglas de documentos llevan LA MISMA CSP: / y /index.html no pueden divergir');
  check(/default-src 'none'/.test(CSP_EST), 'la CSP estática arranca cerrada');
  check(/frame-ancestors 'none'/.test(CSP_EST), "frame-ancestors 'none'");
  check(/base-uri 'none'/.test(CSP_EST), "base-uri 'none': un <base> inyectado repuntaría los links relativos");
  check(/form-action 'self'/.test(CSP_EST),
    "form-action 'self': el <form> de la waitlist no tiene action y lo manda JavaScript, pero si el JS no corre el submit nativo no puede salir del origen");

  // ── Acoplamiento: la CSP tiene que cubrir lo que las páginas PIDEN de verdad.
  // Este es el check que importa: si mañana alguien agrega un script, una
  // tipografía o un iframe de otro host y no toca la CSP, esto falla acá y no
  // en producción con la página rota.
  const PAGINAS = ['index.html', 'privacidad.html', 'terminos.html', ...[...ARTICULOS, ...IDIOMAS].map((a) => `${a}.html`)];
  const externos = new Set();
  let inlineScript = false;
  let inlineStyle = false;
  let media = false;
  for (const f of PAGINAS) {
    const html = readFileSync(join(ROOT, f), 'utf8');
    // SUBRECURSOS (lo que el browser baja), no <a href>, que es navegación y
    // ninguna directiva de fetch alcanza.
    // <link rel="canonical|alternate"> es metadato para buscadores: el browser
    // no lo descarga, así que tampoco cuenta.
    for (const m of html.matchAll(/<(?:link|script|img|source|iframe)\b[^>]*\b(?:href|src)="(https?:\/\/[^"]+)"/g)) {
      if (/^<link\b[^>]*\brel="(?:canonical|alternate)"/.test(m[0])) continue;
      externos.add(new URL(m[1]).origin);
    }
    if (/<script>/.test(html)) inlineScript = true;
    if (/<style>/.test(html) || / style="/.test(html)) inlineStyle = true;
    if (/<source\b[^>]*\bsrc="(?!https?:)/.test(html)) media = true;
  }
  // Las tipografías eran de Google: frenaban la primera pintura hasta 1,3 s en el
  // teléfono y le daban la IP de cada visita a un tercero.
  check(externos.size === 0, `ninguna página baja nada de afuera ${[...externos].join(', ')}`);
  for (const f of PAGINAS) {
    const html = readFileSync(join(ROOT, f), 'utf8');
    const pide = [...html.matchAll(/url\((\/fonts\/[^)]+)\)|<link rel="preload" href="([^"]+)"/g)].map((m) => m[1] || m[2]);
    check(pide.length === 3 && pide.every((u) => existsSync(join(ROOT, u))) && (html.match(/font-display:swap/g) || []).length === 2,
      `${f}: las dos tipografías salen de /fonts/ y el texto no las espera`);
  }
  check(/font-src 'self'/.test(CSP_EST), "font-src 'self'");
  const cacheFuentes = valor(reglas.find((r) => r.source === '/fonts/(.*)'), 'Cache-Control');
  check(/max-age=31536000, immutable/.test(cacheFuentes), 'y quedan un año en caché');
  for (const origen of externos) {
    check(CSP_EST.includes(origen), `${origen} está contemplado en la CSP estática`);
  }
  check(!inlineScript || /script-src[^;]*'unsafe-inline'/.test(CSP_EST),
    "hay <script> inline, así que script-src lo permite ('unsafe-inline'; un hash se rompe en silencio con cualquier retoque del formulario)");
  check(!inlineStyle || /style-src[^;]*'unsafe-inline'/.test(CSP_EST), 'hay estilos inline y style-src los permite');
  check(!media || /media-src 'self'/.test(CSP_EST), "el <video> es local, así que media-src 'self'");
  check(/img-src[^;]*data:/.test(CSP_EST) && /img-src[^;]*'self'/.test(CSP_EST),
    "img-src cubre el favicon data: y el poster local del video");
  check(/connect-src 'self'/.test(CSP_EST),
    "connect-src 'self': alcanza porque el formulario postea a /api/waitlist (H2). Si volviera a pegarle directo a Supabase, la CSP lo bloquearía");
  check(/script-src[^;]*'self'/.test(CSP_EST),
    "script-src incluye 'self': hoy no hay scripts externos, pero si el proyecto tiene Vercel Analytics, Vercel inyecta uno del mismo origen");
}

// ══════════════════════════════════════════════════════════════
section('CACHÉ · con tope y con vencimiento (H6)');
// ══════════════════════════════════════════════════════════════
// El Map no tenía ni tope ni descarte: `cache.set` sin `delete`, `clear` ni
// control de tamaño. Cada slug distinto dejaba una entrada para siempre en cada
// instancia caliente, y barrer slugs inexistentes es gratis — las URLs son
// públicas.
{
  const { okCache, missCache, cacheGet, cacheSet, OK_MAX, MISS_MAX } = __internals;
  const T = 2000000000000;

  // ── Tope ───────────────────────────────────────────────────────────────────
  {
    const m = new Map();
    for (let i = 0; i < MISS_MAX + 700; i++) cacheSet(m, `barrido-${i}`, { at: T }, MISS_MAX, TTL_MISS, T);
    check(m.size <= MISS_MAX, `${MISS_MAX + 700} slugs distintos → el Map quedó en ${m.size} (tope ${MISS_MAX})`);
    check(m.has(`barrido-${MISS_MAX + 699}`), 'la última entrada sigue ahí: se descartan las viejas, no las nuevas');
    check(!m.has('barrido-0'), 'y la más vieja por inserción se fue');
  }

  // ── Vencimiento ────────────────────────────────────────────────────────────
  {
    const m = new Map();
    cacheSet(m, 'vieja', { at: T }, 10, 1000, T);
    check(cacheGet(m, 'vieja', 1000, T + 500) !== null, 'dentro de su ventana, la entrada se usa');
    check(cacheGet(m, 'vieja', 1000, T + 1000) === null, 'pasada la ventana NO se usa');
    check(m.has('vieja') === false, 'y además se borra al leerla: el vencimiento libera memoria, no sólo ignora');
  }

  // ── Lo que de verdad hay que proteger ──────────────────────────────────────
  // Un barrido de slugs inexistentes no puede desalojar la copia de rescate de
  // un negocio real. Por eso son DOS Maps y no uno con presupuesto compartido.
  {
    const handler = require(join(ROOT, 'api', 'page.js'));
    const realFetch = globalThis.fetch;
    const realNow = Date.now;
    const realErr = console.error;
    const PAGINA = { name: 'Café Luna', wa_link: 'https://wa.me/5491155554444', catalog: [{ name: 'Flat white' }] };

    async function visita(slug, existe, at) {
      globalThis.fetch = existe
        ? async () => ({ status: 200, ok: true, json: async () => ({ ok: true, page: PAGINA }) })
        : async () => ({ status: 404, ok: false, json: async () => ({ ok: false, error: 'not_found' }) });
      Date.now = () => at;
      console.error = () => {};
      const res = { headers: {}, code: null, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, send() { return this; } };
      await handler({ query: { slug } }, res);
      console.error = realErr; Date.now = realNow; globalThis.fetch = realFetch;
      return res;
    }

    await visita('negocio-que-paga', true, T);
    check(okCache.has('negocio-que-paga'), 'setup · el negocio tiene su copia de rescate');

    const misesAntes = missCache.size;
    for (let i = 0; i < MISS_MAX + 200; i++) await visita(`inventado-${i}`, false, T);
    check(missCache.size <= MISS_MAX, `tras ${MISS_MAX + 200} slugs inventados, missCache quedó en ${missCache.size}`);
    check(okCache.has('negocio-que-paga'),
      'y la copia de rescate del negocio REAL sigue intacta: el barrido no le puede sacar el lugar');
    check(misesAntes >= 0 && okCache.size <= OK_MAX, `okCache dentro de su propio tope (${okCache.size} ≤ ${OK_MAX})`);

    // Y sigue sirviendo para lo que existe: motor caído después del barrido.
    globalThis.fetch = async () => { throw new Error('down'); };
    Date.now = () => T + 6 * 60 * 1000;
    console.error = () => {};
    const res = { headers: {}, code: null, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, send() { return this; } };
    await handler({ query: { slug: 'negocio-que-paga' } }, res);
    console.error = realErr; Date.now = realNow; globalThis.fetch = realFetch;
    check(res.code === 200, 'con el motor caído después del barrido, el negocio real se sigue sirviendo desde el rescate');
  }
}

// ══════════════════════════════════════════════════════════════
section('LO QUE DECIMOS · la portada no promete lo que no existe');
// ══════════════════════════════════════════════════════════════
// No es cuidar el estilo: cada una de estas frases estuvo publicada y era falsa.
{
  const portadas = ['index.html', 'en.html', 'pt.html'].map((f) => [f, readFileSync(join(ROOT, f), 'utf8')]);
  // Los textos de cada etapa son fijos y nuestros (vos-app/src/offer-modes.js): no
  // hay dónde cargar uno aprobado por el cliente.
  for (const [f, html] of portadas) {
    check(!/aprueb|aprob|approv|aprov/i.test(html), `${f}: no dice que la desarrolladora aprueba los textos`);
  }
  const pozo = readFileSync(join(ROOT, 'proyecto-en-pozo-consultas-whatsapp.html'), 'utf8');
  check(!/los aprueba la desarrolladora|que aprueba tu equipo|textos aprobados para/i.test(pozo), 'la guía de pozo tampoco: queda sólo el consejo general');
  // BloqueRaíz y Avala llevan el estado que muestra actavia.tech (status.pilot y
  // status.prelaunch). Si allá cambia, cambia acá: los dos sitios dicen lo mismo.
  const ESTADO = {
    'index.html': ['Completo en la red de pruebas', 'Prelanzamiento', /podés usar uno, dos o los tres/],
    'en.html': ['Complete on the test network', 'Pre-launch', /use one, two or all three/],
    'pt.html': ['Completo na rede de testes', 'Pré-lançamento', /use um, dois ou os três/],
  };
  for (const [f, html] of portadas) {
    const [red, pre, viejo] = ESTADO[f];
    const rol = (nombre) => html.match(new RegExp(`<span class="rol">([^<]*)</span>\\s*<h3>${nombre}</h3>`))?.[1] || '';
    check(rol('BloqueRaíz').endsWith(red), `${f}: BloqueRaíz, «${red}»`);
    check(rol('Avala').endsWith(pre), `${f}: Avala, «${pre}»`);
    check(!viejo.test(html), `${f}: no los ofrece como usables hoy`);
  }
  for (const [f, otro, aviso] of [['en.html', 'en', '(in Spanish)'], ['pt.html', 'pt', '(em espanhol)']]) {
    const html = readFileSync(join(ROOT, f), 'utf8');
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    const textos = ld['@graph'].map((n) => n.description).filter(Boolean);
    check(textos.length === 2 && !textos.some((t) => /desarrolladora|interesados/.test(t)), `${f}: los datos estructurados también están traducidos (${otro})`);
    const legales = [...html.matchAll(/<a href="(?:privacidad\.html|terminos\.html|\/privacidad)"[^>]*>([^<]*)</g)].map((m) => m[1]);
    check(legales.length === 3 && legales.every((t) => t.endsWith(aviso)), `${f}: avisa que las páginas legales están en español`);
  }
  for (const [f, html] of portadas) check(/<\/b><br>[a-zà-ú]/.test(html.match(/<p class="modal-cond">.*/)[0]), `${f}: después de los dos puntos va minúscula`);
  // El plan tiene una base mensual que se cobra aun sin uso (vos-app/src/billing-config.js).
  const PRECIO = {
    'index.html': [/plan mensual incluye una cantidad de conversaciones/, /pagás por lo que usás|se cobra por uso/i],
    'en.html': [/monthly plan includes a set number of conversations/, /pay for what you use|usage-based billing/i],
    'pt.html': [/plano mensal inclui uma quantidade de conversas/, /paga pelo que usa|cobrança por uso/i],
  };
  for (const [f, html] of portadas) {
    check(PRECIO[f][0].test(html) && !PRECIO[f][1].test(html), `${f}: dice que hay una base mensual, no «pagás por lo que usás»`);
  }
}

// ══════════════════════════════════════════════════════════════
section('LEGALES · la política y los términos no afirman lo que el motor no hace');
// ══════════════════════════════════════════════════════════════
// El texto corregido lo aprueba Luis y viaja en su propio PR. Hasta que entre, el que está
// publicado (reconocido por su hash) figura como pendiente; cualquier otra versión cumple o
// la suite falla. No hay forma de volver a escribir estas frases sin que se note.
{
  const PUBLICADO = {
    'terminos.html': '7b5c041cd342c0b38ccaf8bfbfb61dacce214a86564219eb23520bbb2f917e47',
  };
  // Sólo se corrigieron el teléfono y el plazo. Para esta versión, reconocida por su hash,
  // valen las dos primeras reglas; las demás siguen esperando el texto del abogado.
  const PARCIAL = { 'privacidad.html': { hash: '2f819cf346c53b37ebb3ace44da40329176171b3e8b70248a6c2aeb8336c3946', reglas: 2 } };
  const REGLAS = {
    'privacidad.html': [
      ['no dice que el teléfono se guarda cifrado: se guarda como llega', (t) => !/tal cual|nunca guardamos tu número|texto plano|no se puede revertir|encriptad/i.test(t)],
      ['no promete un borrado que nadie ejecuta', (t) => !/hasta 12 meses/.test(t)],
      ['nombra cada canal', (t) => /por WhatsApp, por Instagram o por el chat de su página web/.test(t)],
      ['nombra cada proveedor', (t) => ['Meta', 'Anthropic', 'Supabase', 'Render', 'Vercel', 'Resend', 'Sentry', 'Google'].every((p) => t.includes(p))],
      ['dice qué se guarda de la IP al pedir una demo', (t) => /código derivado de tu dirección IP/.test(t)],
      ['los títulos no saltan de h1 a h3', (t) => !/<h3/.test(t)],
    ],
    'terminos.html': [
      ['no describe el modo borrador, que ya no existe', (t) => !/modo borrador|prepara borradores/i.test(t)],
      ['dice que hay un plan mensual', (t) => /plan mensual/.test(t)],
      ['los títulos no saltan de h1 a h3', (t) => !/<h3/.test(t)],
    ],
  };
  for (const [f, reglas] of Object.entries(REGLAS)) {
    const html = readFileSync(join(ROOT, f), 'utf8');
    const cuerpo = html.slice(html.indexOf('<body>'));
    const huella = createHash('sha256').update(cuerpo).digest('hex');
    if (huella === PUBLICADO[f]) {
      console.log(`  · PENDIENTE ${f}: sigue el texto viejo, falta aprobar el PR legal`);
      continue;
    }
    const exigidas = huella === PARCIAL[f]?.hash ? reglas.slice(0, PARCIAL[f].reglas) : reglas;
    for (const [que, cumple] of exigidas) check(cumple(cuerpo), `${f}: ${que}`);
    for (const [que] of reglas.slice(exigidas.length)) console.log(`  · PENDIENTE ${f}: ${que}`);
  }
}

// ══════════════════════════════════════════════════════════════
section('LEGIBLE · contraste, pie, diálogo y movimiento');
// ══════════════════════════════════════════════════════════════
{
  const leer = (f) => readFileSync(join(ROOT, f), 'utf8');
  const luz = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
  const razon = (a, b) => { const [x, y] = [luz(a), luz(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const color = (html, v) => html.match(new RegExp(`--${v}:(#[0-9A-Fa-f]{6})`))[1];
  const home = leer('index.html');
  for (const fondo of ['arena', 'crema']) {
    const r = razon(color(home, 'senal-texto'), color(home, fondo));
    check(r >= 4.5, `portada: el verde de los textos chicos sobre ${fondo} da ${r.toFixed(2)} (mínimo 4,5)`);
  }
  for (const f of ['privacidad.html', 'terminos.html']) {
    const css = leer(f).match(/<style>[\s\S]*?<\/style>/)[0];
    check(!/\.priv-(?:updated|sec p|draft p)\{[^}]*opacity/.test(css), `${f}: ningún texto se aclara con opacidad`);
    const fecha = css.match(/\.priv-updated\{[^}]*color:(#[0-9A-Fa-f]{6})/)?.[1];
    check(fecha && razon(fecha, color(css, 'paper')) >= 4.5, `${f}: la fecha se lee`);
  }
  for (const f of ['index.html', 'privacidad.html', 'terminos.html', ...[...ARTICULOS, ...IDIOMAS].map((a) => `${a}.html`)]) {
    const css = leer(f).match(/<style>([\s\S]*?)<\/style>/)[1].trim();
    check(/\.foot a\{[^}]*min-height:32px;text-decoration:underline/.test(css) && /max-width:760px\)\{\.foot\{padding-bottom:100px/.test(css),
      `${f}: los enlaces del pie se distinguen, se aciertan y no quedan bajo el botón de WhatsApp`);
    check(/@media\(prefers-reduced-motion:reduce\)\{html\{scroll-behavior:auto\}[^\n]*$/.test(css), `${f}: respeta «reducir movimiento», y es la última regla`);
  }
  for (const f of ['index.html', ...IDIOMAS.map((a) => `${a}.html`)]) {
    // El guion real del diálogo contra un DOM de juguete.
    const guion = [...leer(f).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
    const dialogo = guion.slice(guion.indexOf('(function () {', guion.indexOf('Modal "')));
    let foco = 'afuera';
    const el = (id) => ({ hidden: true, on: {}, addEventListener(t, fn) { this.on[t] = fn; }, focus() { foco = id; } });
    const els = { coexInfoBtn: el('abrir'), coexModal: el('modal'), coexModalClose: el('cerrar') };
    const doc = { body: { style: {} }, on: {}, activeElement: els.coexInfoBtn, getElementById: (id) => els[id],
      addEventListener(t, fn) { this.on[t] = fn; }, removeEventListener(t) { delete this.on[t]; } };
    new Function('document', dialogo)(doc);
    els.coexInfoBtn.on.click();
    foco = 'afuera';
    let frenado = false;
    doc.on.keydown({ key: 'Tab', preventDefault() { frenado = true; } });
    const adentro = frenado && foco === 'cerrar';
    doc.on.keydown({ key: 'Escape', preventDefault() {} });
    check(adentro && els.coexModal.hidden && foco === 'abrir', `${f}: Tab no se escapa del diálogo, y Escape lo cierra y devuelve el foco`);
  }
}

// ══════════════════════════════════════════════════════════════
section('REPO · lo que se publica y con qué Node');
// ══════════════════════════════════════════════════════════════
{
  const ignora = readFileSync(join(ROOT, '.vercelignore'), 'utf8').split('\n');
  for (const x of ['test/', 'src/', 'build.mjs', 'CNAME']) check(ignora.includes(x), `${x} no se publica en vos.chat`);
  check(!ignora.some((x) => /^(?:api|fonts|videos|package\.json|vercel\.json|\*|.*\.html)/.test(x)), 'y no se deja afuera nada que el sitio necesite');
  // Sin "type" (cambiaría cómo se leen api/*.js) y sin "build" (Vercel lo correría).
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  check(pkg.engines?.node === '24.x' && !pkg.type && !pkg.scripts && !pkg.dependencies, 'package.json fija Node 24 y nada más');
  check(readFileSync(join(ROOT, '.github/workflows/pruebas.yml'), 'utf8').includes('node-version: 24'), 'la misma versión con la que corren las pruebas');
}

// ══════════════════════════════════════════════════════════════
section('REPO · lo generado está al día con su fuente');
// ══════════════════════════════════════════════════════════════
{
  const r = spawnSync(process.execPath, ['build.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
  check(r.status === 0, `en.html, pt.html, los artículos y el sitemap salen de src/ ${r.stderr.trim()}`);
  const mapa = readFileSync(join(ROOT, 'sitemap.xml'), 'utf8');
  for (const f of readdirSync(ROOT).filter((x) => x.endsWith('.html'))) {
    const html = readFileSync(join(ROOT, f), 'utf8');
    if (/<meta name="robots" content="[^"]*noindex/.test(html)) continue;
    const url = html.match(/<link rel="canonical" href="([^"]*)">/)?.[1];
    check(url && mapa.includes(`<loc>${url}</loc>`), `${f} está en el sitemap`);
  }
  check(!/new Date\(|Date\.now/.test(readFileSync(join(ROOT, 'build.mjs'), 'utf8')), 'y construir dos días distintos da lo mismo');
}

// ══════════════════════════════════════════════════════════════
section('REPO · las pruebas corren solas en cada PR');
// ══════════════════════════════════════════════════════════════
{
  const yml = readFileSync(join(ROOT, '.github/workflows/pruebas.yml'), 'utf8');
  const suites = readdirSync(join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs'));
  for (const f of suites) check(yml.includes(`run: node test/${f}`), `corre test/${f}`);
  check(/^ {2}pull_request:/m.test(yml) && /branches: \[main\]/.test(yml), 'en cada PR y en cada push a main');
  check(/^permissions:\n {2}contents: read$/m.test(yml), 'sólo con permiso de lectura');
  const usos = [...yml.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
  check(usos.length > 0 && usos.every((u) => /@[0-9a-f]{40}$/.test(u)), 'y con las acciones fijadas por hash');
}

// ══════════════════════════════════════════════════════════════
section('REPO · ningún binario grande nuevo (H7)');
// ══════════════════════════════════════════════════════════════
// El video de 5,37 MB se deja donde está: no hay Git LFS, ni Vercel Blob, ni
// CDN configurado, y Vercel despliega desde git — sacarlo del repo lo saca del
// sitio. Con una sola versión de cada archivo, hoy no molesta.
//
// Lo que sí molesta es el PRÓXIMO: cada recorte nuevo suma otros ~5 MB al
// historial, para siempre, aunque después se borre el archivo. Este check está
// para que esa decisión se tome a propósito y no por inercia.
{
  const UN_MB = 1024 * 1024;
  const PERMITIDOS = ['videos/vos-explainer.mp4'];

  const grandes = [];
  (function recorrer(dir, rel) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const ruta = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) recorrer(join(dir, e.name), ruta);
      else if (statSync(join(dir, e.name)).size > UN_MB) grandes.push(ruta);
    }
  })(ROOT, '');

  const inesperados = grandes.filter((f) => !PERMITIDOS.includes(f));
  check(inesperados.length === 0,
    inesperados.length === 0
      ? `los únicos binarios >1 MB son los previstos (${grandes.join(', ') || 'ninguno'})`
      : `ARCHIVO GRANDE NUEVO: ${inesperados.join(', ')} — ver "El video sigue en git" en el README antes de commitearlo`);
  check(grandes.length === PERMITIDOS.length && PERMITIDOS.every((f) => grandes.includes(f)),
    'y el video previsto sigue donde tiene que estar (si se movió a un CDN, actualizar esta lista y el README)');
}

// ══════════════════════════════════════════════════════════════
section('MOTOR · sólo él dice «no existe»; la copia no alarga los 5 minutos; un barrido no le gasta el cupo a nadie');
// ══════════════════════════════════════════════════════════════
{
  const handler = require(join(ROOT, 'api', 'page.js'));
  const { okCache, missCache } = __internals;
  const real = [globalThis.fetch, Date.now, console.error];
  const T = 1800000000000;
  const PAGINA = { ok: true, page: { name: 'Café Luna', wa_link: 'https://wa.me/5491155554444' } };
  const motor = (status, body) => async () => ({ status, ok: status === 200, json: async () => { if (typeof body === 'string') throw new SyntaxError('no es JSON'); return body; } });
  const NO_EXISTE = motor(404, { ok: false, error: 'not_found' });
  const HTML_404 = motor(404, '<html>Not Found</html>');
  async function pedir(slug, fetchImpl, at, ip = null) {
    const logs = []; let consultas = 0;
    globalThis.fetch = (...a) => { consultas += 1; return fetchImpl(...a); };
    Date.now = () => at; console.error = (l) => logs.push(JSON.parse(l));
    const res = { headers: {}, code: null, body: '', setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, send(b) { this.body = b; return this; } };
    await handler({ query: { slug }, headers: ip ? { 'x-real-ip': ip } : {} }, res);
    [globalThis.fetch, Date.now, console.error] = real;
    return { code: res.code, cache: res.headers['Cache-Control'], espera: res.headers['Retry-After'], body: res.body, logs, consultas };
  }
  okCache.clear(); missCache.clear();

  let r = await pedir('cafe-luna', motor(200, PAGINA), T);
  check(r.code === 200 && r.cache === 'public, s-maxage=300, stale-while-revalidate=60', `recién leída: ${r.cache}`);
  r = await pedir('cafe-luna', NO_EXISTE, T + 299_000);
  check(r.code === 200 && r.consultas === 0 && r.cache === 'public, s-maxage=1', `una copia de 299 s sale con lo que le queda (${r.cache})`);
  r = await pedir('cafe-luna', HTML_404, T + 400_000);
  check(r.code === 200 && r.logs.length === 1 && r.logs[0].step === 'engine_shape' && okCache.has('cafe-luna'), 'un 404 que no es del motor no baja la página: sale la copia y queda registrado');
  r = await pedir('otro-negocio', HTML_404, T);
  check(r.code === 503 && r.cache === 'no-store' && !missCache.has('otro-negocio'), 'y sin copia es 503, no «no existe»');
  for (const page of [{}, { name: '' }, { name: '  ' }, { name: null }, 'texto', ['a'], true]) {
    r = await pedir('cafe-luna', motor(200, { ok: true, page }), T + 400_000);
    check(r.code === 200 && r.body.includes('Café Luna') && okCache.get('cafe-luna').page.name === 'Café Luna', `page = ${JSON.stringify(page)}: sale la copia buena y no se pisa`);
  }
  r = await pedir('cafe-luna', NO_EXISTE, T + 400_000);
  check(r.code === 404 && r.cache === 'public, s-maxage=60' && !okCache.has('cafe-luna'), 'el «no existe» del motor sí la baja');

  // ── Cuánto se guarda cada respuesta, y hasta cuándo sirve una copia ────────
  const HORA = 3_600_000;
  const CAIDO = async () => { throw new Error('ECONNREFUSED'); };
  await pedir('panaderia', motor(200, PAGINA), T);
  r = await pedir('panaderia', CAIDO, T + 23 * HORA);
  check(r.code === 200 && r.cache === 'public, s-maxage=60', `motor caído, copia de 23 h: sale, por un minuto (${r.cache})`);
  r = await pedir('panaderia', motor(500, PAGINA), T + 23 * HORA);
  check(r.code === 200 && r.logs[0]?.step === 'engine_fetch' && okCache.get('panaderia').at === T && !missCache.has('panaderia'),
    'un 500 del motor no la da por despublicada ni la renueva, traiga lo que traiga');
  r = await pedir('panaderia', CAIDO, T + 25 * HORA);
  check(r.code === 503 && r.cache === 'no-store', 'a las 25 h ya no se sirve: 503, y sin guardar');
  for (const slug of ['ab', 'a'.repeat(61)]) {
    r = await pedir(slug, motor(200, PAGINA), T);
    check(r.code === 404 && r.consultas === 0 && r.cache === 'public, s-maxage=300', `un slug de ${slug.length} letras es 404 sin preguntarle al motor`);
  }
  r = await pedir('a'.repeat(60), motor(200, PAGINA), T);
  check(r.code === 200, 'uno de 60 sí se consulta');
  // Un motor que no contesta: el reloj se adelanta para no esperar los 5 s.
  const relojReal = globalThis.setTimeout;
  const plazos = [];
  globalThis.setTimeout = (fn, ms, ...a) => { plazos.push(ms); return relojReal(fn, 0, ...a); };
  const mudo = (_url, init) => new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason)));
  r = await Promise.race([pedir('mudo', mudo, T), new Promise((s) => relojReal(() => s(null), 200))]);
  globalThis.setTimeout = relojReal;
  [globalThis.fetch, Date.now, console.error] = real;
  check(r?.code === 503 && plazos[0] === 5000, 'un motor que no contesta se corta a los 5 s');

  const barrido = [];
  for (let i = 0; i < 25; i++) barrido.push(await pedir(`ruta-inventada-${i}`, NO_EXISTE, T + 500_000, '203.0.113.9'));
  check(barrido.filter((x) => x.consultas).length === 20, '25 rutas inventadas desde una IP: 20 consultas al motor');
  check(barrido.slice(20).every((x) => x.code === 429 && x.cache === 'no-store' && x.espera === '60'), 'las otras 5 reciben 429 con Retry-After, nunca 404: no sabemos si existen');
  r = await pedir('cafe-luna', motor(200, PAGINA), T + 500_000, '203.0.113.10');
  check(r.code === 200, 'y otro visitante abre la suya');
  r = await pedir('cafe-luna', motor(200, PAGINA), T + 500_000, '203.0.113.9');
  check(r.code === 200 && r.consultas === 0, 'al frenado le siguen saliendo las que ya están en memoria');
  okCache.clear(); missCache.clear();
}

// ── Veredicto ────────────────────────────────────────────────
section('VEREDICTO');
const ok = failed === 0;
console.log('');
console.log(ok
  ? '  ╔══════════════════════════════════════════╗\n  ║   api/page.js: PASS ✓                    ║\n  ╚══════════════════════════════════════════╝'
  : '  ╔══════════════════════════════════════════╗\n  ║   api/page.js: FAIL ✗                    ║\n  ╚══════════════════════════════════════════╝');
console.log(`  Checks: ${passed} passed${failed ? ', ' + failed + ' failed' : ''}`);
process.exit(ok ? 0 : 1);
