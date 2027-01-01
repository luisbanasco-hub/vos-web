# PROPUESTA: política de privacidad de vos.chat con Actavia como encargada

**Sin aprobar y sin publicar.** No reemplaza a `privacidad.html`: la aprueban Luis y el abogado, y recién ahí se pasa a la página (con su inglés, su portugués y la huella de `test/page.test.mjs`).
Parte del texto que ya esperaba aprobación en la rama `l/arreglo-21dic-webs-2-legal` y cambia los roles. Aprobar ésta deja sin uso a aquélla.

## Por qué

- La política publicada presenta a Actavia como responsable de todo, también de las charlas de los clientes de cada negocio. Quien decide para qué se usan esas charlas es el negocio; Actavia las trata por cuenta de él.
- La política publicada dice dos cosas que el código no hace:
  - «Nunca guardamos tu número de teléfono tal cual». Falso: el número está sin cifrar por nuestra parte en `messages.customer_phone`, `memory.key` y `leads.contact_phone`. Sólo el contador de uso guarda un código.
  - «Hasta 12 meses». Hoy no hay ningún borrado automático encendido.
- Tampoco nombra a Resend, Sentry ni Google, ni dice en qué país están los datos.

**Estas dos frases conviene corregirlas ya**, aunque el resto espere.

## Lo que falta completar

| Marcador | Qué es |
|---|---|
| [razón social] | La sociedad que figura como titular. Hoy la página dice Actavia LLC |
| [domicilio] | El domicilio de esa sociedad. Hoy hay uno en vos.chat (San Isidro) y otro en actavia.tech (Wyoming) |
| [número de inscripción] | El de la base ante la AAIP, si corresponde inscribirla |
| [fecha de publicación] | El día que se publique |

---

## Texto propuesto

# Política de privacidad

Última actualización: [fecha de publicación]

## 1. Quién es responsable de tus datos

VOS es el servicio de [razón social], con domicilio en [domicilio] («Actavia»). Un negocio lo contrata para atender a sus clientes por WhatsApp, Instagram o el chat de su página web.

**Si le escribiste a un negocio que usa VOS,** el responsable de tus datos es ese negocio: decide para qué los usa y por cuánto tiempo. Actavia es la encargada: los guarda y los procesa por cuenta del negocio y siguiendo sus instrucciones, no los usa para fines propios y no los comparte con otros negocios.

**Actavia es la responsable** en estos casos: si tenés una cuenta de VOS, si pediste una demo o te anotaste en la lista de espera en vos.chat, y si le escribiste a Actavia.

Para cualquier consulta: contact@actavia.tech.

## 2. Qué datos se guardan

**Si le escribís a un negocio que usa VOS,** por WhatsApp, por Instagram o por el chat de su página web: el texto de tus mensajes y de las respuestas; tu número de teléfono si escribís por WhatsApp, porque hace falta para responderte; si escribís por Instagram o por la web, el identificador que da Instagram o el que genera el chat; tu nombre de perfil, si la plataforma lo informa; y, si llegaste desde un anuncio o una red social, de cuál. El chat de la web guarda además los últimos mensajes en tu propio navegador.

Si mostrás interés en lo que ofrece el negocio, se arma una ficha para que te pueda contactar. Puede incluir tu nombre, tu número u otro contacto que des, qué buscás, tu presupuesto, la forma de pago, el plazo, si necesitás crédito, la visita que pediste, un resumen y una estimación de tu interés.

Si el negocio te pregunta si querés recibir promociones, se guardan tu número, la pregunta, lo que contestaste y cuándo. También el pedido de no recibir más.

VOS no escucha los audios ni abre las fotos, los videos o los archivos que mandes: no los descarga ni los guarda. Puede quedar anotado que mandaste uno, con el texto que lo acompañaba.

**Si tenés una cuenta de VOS:** el nombre, el rubro y la descripción del negocio; tu número de WhatsApp y tu email; el número, la cuenta de Instagram y el sitio que conectes; los contactos de tu equipo que reciben avisos; lo que cargues sobre el negocio; y cuántas conversaciones tuviste, para la factura. Las conversaciones o capturas que uses para enseñarle tu estilo se procesan en el momento y no se guardan. Si autorizás la lectura del historial al conectar tu número, Meta entrega una sola vez hasta 180 días de chats: se usan sólo los mensajes que escribió tu negocio y se descartan los de tus clientes. Pueden quedar frases cortas de tu negocio, sin los datos personales que detectamos.

**Si pediste una demo o estás en la lista de espera:** tu email, tu número de WhatsApp si lo dejaste, desde dónde te anotaste y la fecha. Para frenar envíos abusivos queda además, por poco tiempo, un código derivado de tu dirección IP o, si no está disponible, la dirección del servidor que recibe el formulario.

Dar tus datos es opcional. Sin un contacto, no se te puede responder; si un dato está mal, la respuesta puede no llegarte.

## 3. Te contesta un asistente con inteligencia artificial

Las respuestas de VOS las escribe un asistente con inteligencia artificial, no una persona. Podés pedir que siga alguien del equipo del negocio.

> **Nota para quien aprueba:** es cierto hoy. Que el asistente **siempre lo diga si se lo preguntan** depende de prender `agente_transparencia` en cada negocio; no escribirlo acá hasta que esté prendido en todos.

## 4. Para qué se usan

Por cuenta del negocio: para responderte con su información, para que pueda ver y seguir la conversación, para avisarle cuando tiene que intervenir una persona y para registrar si aceptás promociones.

Por cuenta de Actavia: para administrar las cuentas, calcular la factura según el uso, contactarte si pediste una demo, y detectar y corregir fallas.

No se venden.

## 5. Quién más los recibe y en qué países están

Actavia usa estos proveedores. Varios guardan o procesan los datos fuera de la Argentina, sobre todo en los Estados Unidos.

- **Supabase**: la base de datos. Estados Unidos.
- **Render**: el programa de VOS. Estados Unidos.
- **Vercel**: las páginas y el formulario de demo.
- **Meta** (WhatsApp e Instagram): por ahí viajan los mensajes de esos canales, según sus propias políticas.
- **Anthropic** (Claude): procesa el texto de las conversaciones para escribir las respuestas.
- **Resend**: manda los correos de aviso. El de un interesado lleva su nombre y su contacto.
- **Sentry**: avisa de errores técnicos. Antes se sacan los textos de los mensajes y se enmascaran los teléfonos.
- **Google**: si el dueño importa los datos de su negocio desde Google Maps o entra con su cuenta de Google. Algunas páginas cargan tipografías de Google, que recibe tu dirección IP.

El negocio recibe tu ficha por correo o por WhatsApp, y en su propio sistema de gestión si lo conectó.

## 6. Cómo se protegen

Cada negocio ve sólo las conversaciones y las fichas de sus propios clientes. Las personas de Actavia que operan VOS pueden acceder para operar el servicio y dar soporte. Para contar las conversaciones se usa un código en lugar del número.

## 7. Por cuánto tiempo

Las conversaciones y las fichas se guardan mientras el negocio use VOS, o hasta que el negocio o vos pidan borrarlas. Hoy no hay un borrado automático. El negocio tiene su propia copia en su WhatsApp, su Instagram o su correo, y sobre esa copia decide él.

Si un negocio deja de usar VOS puede pedir que se borren sus datos y los de sus clientes. Actavia puede conservar los datos de facturación que la ley obligue a guardar.

## 8. Tus derechos

Podés pedir ver, corregir o borrar tus datos, gratis.

- **Ver tus datos:** la respuesta llega dentro de los 10 días corridos.
- **Corregirlos o borrarlos:** dentro de los 5 días hábiles.

Si le escribiste a un negocio, pedíselo al negocio. También podés escribir a contact@actavia.tech: le pasamos el pedido al negocio y lo ayudamos a resolverlo. Si Actavia es la responsable, lo resolvemos nosotros por ese mismo correo.

LA AGENCIA DE ACCESO A LA INFORMACIÓN PÚBLICA, en su carácter de Órgano de Control de la Ley N° 25.326, tiene la atribución de atender las denuncias y reclamos que interpongan quienes resulten afectados en sus derechos por incumplimiento de las normas vigentes en materia de protección de datos personales. www.argentina.gob.ar/aaip

## 9. Menores de edad

VOS está pensado para negocios y sus clientes. Las cuentas son para mayores de 18 años.

## 10. Cambios y ley aplicable

Si cambia algo importante, lo avisamos por los medios de contacto que tengamos. Se rige por las leyes de la República Argentina.

---

## Para el abogado

1. **El contrato con cada negocio tiene que decir lo mismo** que el punto 1. Sin un contrato de encargo firmado, el texto solo no alcanza. No encontré uno en los repos.
2. ¿Quién es el titular: la LLC de Wyoming o una sociedad argentina? De eso dependen [razón social], [domicilio] y la inscripción.
3. ¿Hace falta algo más para que los datos estén en los Estados Unidos (cláusulas o consentimiento)?
4. El punto 7 dice la verdad de hoy. La regla interna es borrar a los 90 días, y el borrado automático está escrito y apagado. Si se enciende, conviene publicar ese plazo.
5. La multa nueva (Ley 27.846) se sancionó el 22-dic-2026 y al 31-dic no está publicada: no se la da por vigente.
