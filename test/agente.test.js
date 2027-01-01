import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { beforeEach, test } from "node:test"
import { loNuevo, preguntar } from "../src/clientes.js"
import { clientesEsperando } from "../src/espera.js"
import { fuentes, prepararRespuesta } from "../src/responder.js"
import { trabajar } from "../src/index.js"
import { autorizarEnvios, marcarAbierto, verEnvios } from "../src/operacion.js"
import { numeroWhatsApp, sinDocumentos } from "../src/texto.js"
import { momentoSalida } from "../src/tiempo.js"
import { d1 } from "./d1.js"

const ESQUEMA = `
CREATE TABLE tours (id TEXT, organization_id TEXT, name TEXT, active INTEGER DEFAULT 1, price_cents INTEGER DEFAULT 6000);
CREATE TABLE hotels (id TEXT, organization_id TEXT, name TEXT, active INTEGER DEFAULT 1);
CREATE TABLE drivers (id TEXT, organization_id TEXT DEFAULT 'o', name TEXT, phone TEXT, active INTEGER DEFAULT 1);
CREATE TABLE agents (id TEXT, organization_id TEXT DEFAULT 'o', name TEXT, active INTEGER DEFAULT 1);
CREATE TABLE meal_options (id TEXT, organization_id TEXT DEFAULT 'o', name TEXT, active INTEGER DEFAULT 1);
CREATE TABLE guides (id TEXT, organization_id TEXT DEFAULT 'o', name TEXT, phone TEXT, active INTEGER DEFAULT 1);
CREATE TABLE reservations (id TEXT PRIMARY KEY, organization_id TEXT, code TEXT, date TEXT, time TEXT,
  customer_name TEXT, people INTEGER, tour_id TEXT, hotel_id TEXT, pickup_point TEXT, driver_id TEXT,
  guide_id TEXT, note TEXT, payment_pending INTEGER, status TEXT, net_rate_cents INTEGER DEFAULT 6000, deposit_cents INTEGER DEFAULT 0, ticket_count INTEGER DEFAULT 0, agent_id TEXT,
  guide_paid_at INTEGER, agent_commission_paid_at INTEGER, updated_at INTEGER, UNIQUE (organization_id, code));
INSERT INTO tours (id, organization_id, name, active) VALUES ('t1', 'o', 'Manuel Antonio', 1), ('t2', 'o', 'Rainmaker', 1);
INSERT INTO hotels VALUES ('h1', 'o', 'Los Altos', 1);
INSERT INTO drivers (id, name) VALUES ('d1', 'Chofer');
INSERT INTO guides (id, name, phone) VALUES ('g1', 'Ana <Guía>', '8888-7777'), ('g2', 'Luis', NULL);
INSERT INTO reservations (id, organization_id, code, date, time, customer_name, people, tour_id, hotel_id, pickup_point, driver_id, guide_id, note, payment_pending, status) VALUES
  ('r1','o','T9','2027-01-11','07:30','Uno',2,'t1','h1',NULL,'d1','g1',NULL,1,'confirmed'),
  ('r2','o','T10','2027-01-11','13:00','Dos',3,'t2',NULL,'Muelle',NULL,'g1',NULL,1,'confirmed'),
  ('r3','o','T11','2027-01-11','09:00','Tres',1,'t1',NULL,NULL,NULL,'g2',NULL,1,'confirmed'),
  ('r4','o','T12','2027-01-11','10:00','Cuatro',4,'t1',NULL,NULL,NULL,NULL,NULL,1,'confirmed'),
  ('r5','o','T13','2027-01-11','10:00','Cancelada',4,'t1',NULL,NULL,NULL,'g1',NULL,1,'cancelled'),
  ('v1','o','X1','2026-01-05','07:40','Antes',2,'t1',NULL,NULL,NULL,NULL,NULL,0,'confirmed'),
  ('v2','o','X2','2026-01-06','19:00','Antes',2,'t1',NULL,NULL,NULL,NULL,NULL,0,'confirmed'),
  ('v3','o','X3','2026-01-07','19:10','Antes',2,'t1',NULL,NULL,NULL,NULL,NULL,0,'confirmed');`

const TARDE = Date.parse("2027-01-10T15:00:00-06:00")
const NOCHE = Date.parse("2027-01-10T19:05:00-06:00")
const completa = {
  tipo: "reserva",
  tours: ["Manuel Antonio National Park Guided Walk"],
  fecha: "2027-01-20",
  hora: "07:30",
  cliente: "Jane Doe",
  personas: 2,
  telefono: "+1 555 000 1111",
  correo: "jane@example.com",
  hotel: "los altos",
  notas: null,
}

let base, env, correos, ia, enviados, fallar, contestados

beforeEach(() => {
  base = new DatabaseSync(":memory:")
  base.exec(ESQUEMA)
  base.exec(`CREATE TABLE "user" (id TEXT PRIMARY KEY, name TEXT, email TEXT, organization_id TEXT)`)
  base.exec(readFileSync(new URL("../migrations/0001_agente.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0002_panel.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0003_autorizar.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0005_mejoras.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0006_hoteles.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0008_avisos_y_solicitudes.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0009_mapa.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0010_ubicacion_automatica.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0012_insistir.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0013_avisos_hotel.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0014_enlace_general.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0015_clientes_esperando.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0016_respuestas.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0018_cupos.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0019_consulta.sql", import.meta.url), "utf8"))
  base.exec("INSERT INTO agente_tareas VALUES ('errores', '[]', 1), ('semana', '2026-12-28', 1)")
  base.prepare("UPDATE agente_tareas SET hecho_en = ? WHERE clave = 'errores'").run(TARDE)
  env = {
    PANEL: "https://epic.test/asistente",
    DB: d1(base),
    ORGANIZACION_ID: "o",
    MODELO_IA: "m",
    REMITENTES: "epicadventurescr.com",
    HORA_GUIAS: "19:00",
    CORREO_DESDE: "Epic <a@b.c>",
    CORREO_DUENO: "dueno@example.com",
    RESEND_API_KEY: "r",
    OPENROUTER_API_KEY: "o",
    GMAIL_CLIENT_ID: "1",
    GMAIL_CLIENT_SECRET: "2",
    GMAIL_REFRESH_TOKEN: "3",
  }
  correos = {}
  ia = {}
  enviados = { resend: [], meta: [], ia: 0 }
  fallar = new Set()
  contestados = undefined
  globalThis.fetch = async (url, opciones = {}) => {
    const { hostname, pathname } = new URL(url)
    if (fallar.has(hostname)) return new Response("", { status: 500 })
    if (hostname === "oauth2.googleapis.com") return Response.json({ access_token: "t" })
    if (hostname === "gmail.googleapis.com") {
      if (pathname.endsWith("/profile")) return Response.json({ emailAddress: "buzon@example.com" })
      if (new URL(url).searchParams.get("q")?.startsWith("to:")) return Response.json({ messages: contestados })
      const id = pathname.split("/messages/")[1]
      if (!id) return Response.json({ messages: Object.keys(correos).map((clave) => ({ id: clave })) })
      const { asunto = "New reservation request — Jane", de = "Web <no-reply@epicadventurescr.com>", auth = "", hora = "7:30 AM", texto } = correos[id]
      return Response.json({
        internalDate: String(TARDE),
        payload: {
          mimeType: "multipart/alternative",
          headers: [
            { name: "Subject", value: asunto },
            { name: "From", value: de },
            { name: "Authentication-Results", value: auth },
          ],
          parts: [{ mimeType: "text/html", body: { data: Buffer.from(texto ?? `<table><tr><td>Name</td><td>${id}</td></tr><tr><td>Time</td><td>${hora}</td></tr></table>`).toString("base64url") } }],
        },
      })
    }
    const cuerpo = JSON.parse(opciones.body)
    if (hostname === "openrouter.ai") {
      enviados.ia++
      const { correo } = JSON.parse(cuerpo.messages[1].content)
      return Response.json({ choices: [{ message: { content: JSON.stringify(ia[/Name (\S+)/.exec(correo)[1]]) } }] })
    }
    if (hostname === "api.resend.com") enviados.resend.push(cuerpo)
    else if (hostname === "graph.facebook.com") enviados.meta.push(cuerpo)
    else throw new Error(`Destino inesperado: ${hostname}`)
    return Response.json({})
  }
})

const correo = (id) => base.prepare("SELECT * FROM agente_correos WHERE id = ?").get(id)
const recibir = (id, datos, extra = {}) => {
  correos[id] = extra
  ia[id] = datos
}

test("un correo completo crea la reserva una sola vez", async () => {
  recibir("a1", completa)
  assert.deepEqual(await trabajar(env, TARDE), [])
  await trabajar(env, TARDE + 300_000)
  const reservas = base.prepare("SELECT * FROM reservations WHERE id LIKE 'res_agente_%'").all()
  assert.equal(reservas.length, 1)
  const [reserva] = reservas
  assert.equal(reserva.code, "T14")
  assert.equal(reserva.tour_id, "t1")
  assert.equal(reserva.hotel_id, "h1")
  assert.equal(reserva.people, 2)
  assert.equal(reserva.payment_pending, 1)
  assert.match(reserva.note, /jane@example\.com/)
  assert.equal(correo("a1").estado, "reservado")
  assert.equal(enviados.ia, 1)
  assert.equal(enviados.resend.length, 0)
})

test("lo incompleto no crea reserva y avisa al dueño una vez", async () => {
  recibir("b1", { ...completa, hora: null, personas: null })
  await trabajar(env, TARDE)
  await trabajar(env, TARDE + 300_000)
  assert.equal(correo("b1").estado, "revisar")
  assert.equal(correo("b1").motivo, "Falta: hora, cantidad de personas.")
  assert.equal(enviados.resend.length, 1)
  assert.equal(enviados.resend[0].to, "dueno@example.com")
})

const revision = {
  "varios tours": [{ ...completa, tours: ["Night Walk", "Nauyaca Waterfalls"] }, {}, /varios tours/],
  "tour desconocido": [{ ...completa, tours: ["Volcán"] }, {}, /catálogo/],
  "salida pasada": [{ ...completa, fecha: "2027-01-02" }, {}, /ya pasó/],
  "fecha inexistente": [{ ...completa, fecha: "2027-02-30" }, {}, /no son válidas/],
  "comentarios que contradicen el formulario": [{ ...completa, duda: "Pide otra fecha en los comentarios." }, {}, /otra fecha/],
  "grupo grande": [{ ...completa, personas: 35 }, {}, /grupo de 35/],
  "remitente ajeno": [completa, { de: "x@evil-epicadventurescr.com" }, /no está autorizado/],
  "remitente falsificado": [completa, { auth: "mx.google.com; dmarc=fail" }, /no está autorizado/],
  "respuesta ilegible de la IA": [{ raro: true }, {}, /No se pudo leer/],
}
for (const [caso, [datos, extra, motivo]] of Object.entries(revision)) {
  test(`pasa a revisión: ${caso}`, async () => {
    recibir("c1", datos, extra)
    await trabajar(env, TARDE)
    assert.equal(correo("c1").estado, "revisar")
    assert.match(correo("c1").motivo, motivo)
    assert.equal(base.prepare("SELECT count(*) AS n FROM reservations").get().n, 8)
  })
}

test("la misma solicitud enviada dos veces no duplica la reserva", async () => {
  recibir("d1", completa)
  recibir("d2", { ...completa, cliente: "JANE DOE" })
  await trabajar(env, TARDE)
  assert.deepEqual([correo("d1").estado, correo("d2").estado].sort(), ["reservado", "revisar"])
})

test("reconoce los tours con los nombres nuevos de la página", async () => {
  recibir("n1", { ...completa, tours: ["Manuel Antonio National Park Guided Tour"] })
  await trabajar(env, TARDE)
  assert.equal(base.prepare("SELECT tour_id FROM reservations WHERE id LIKE 'res_agente_%'").get().tour_id, "t1")
})

test("la publicidad y las respuestas se descartan sin avisar", async () => {
  recibir("e1", { ...completa, tipo: "publicidad" })
  recibir("e2", completa, { asunto: "Re: New reservation request — Jane" })
  await trabajar(env, TARDE)
  assert.equal(correo("e1").estado, "descartado")
  assert.equal(correo("e2").estado, "descartado")
  assert.equal(enviados.ia, 1)
  assert.equal(enviados.resend.length, 0)
})

test("si la IA falla, el correo espera y entra después", async () => {
  recibir("f1", completa)
  fallar.add("openrouter.ai")
  assert.deepEqual(await trabajar(env, TARDE), ["procesarCorreos"])
  assert.equal(correo("f1").estado, "pendiente")
  fallar.clear()
  assert.deepEqual(await trabajar(env, TARDE + 300_000), [])
  assert.equal(correo("f1").estado, "reservado")
})

test("si Gmail falla, la operación de la noche sale igual", async () => {
  fallar.add("oauth2.googleapis.com")
  assert.deepEqual(await trabajar(env, NOCHE), ["importarCorreos"])
  assert.equal(enviados.resend.length, 1)
  assert.match(enviados.resend[0].html, /No pude leer Gmail/)
})

test("antes de la hora autorizada no se envía nada", async () => {
  await trabajar(env, TARDE)
  assert.equal(enviados.resend.length + enviados.meta.length, 0)
})

const MANANA = "2027-01-11"
const conWhatsapp = () =>
  Object.assign(env, { WHATSAPP_TOKEN: "t", WHATSAPP_NUMERO_ID: "1", WHATSAPP_VERSION: "v24.0", WHATSAPP_PLANTILLA: "operacion_guia" })
const estados = async () => Object.fromEntries((await verEnvios(env, MANANA)).envios.map(({ guia, estado }) => [guia, estado]))

test("en la noche el dueño recibe el aviso y los guías nada, aunque WhatsApp esté conectado", async () => {
  conWhatsapp()
  await trabajar(env, NOCHE)
  await trabajar(env, NOCHE + 300_000)
  assert.equal(enviados.meta.length, 0)
  assert.equal(enviados.resend.length, 1)
  const { subject, html } = enviados.resend[0]
  assert.equal(subject, "Por autorizar: operación del 11/01/2027: 4 salidas, 1 sin guía")
  assert.match(html, /operacion=2027-01-11/)
  assert.match(html, /Sin número en Epic/)
  assert.match(html, /Ana &lt;Guía&gt;/)
  assert.doesNotMatch(html, /Cancelada/)
})

test("sin WhatsApp conectado, al autorizar quedan los mensajes para abrirlos a mano", async () => {
  assert.deepEqual(await estados(), { "Ana <Guía>": "por_autorizar", Luis: "sin_telefono" })
  await autorizarEnvios(env, MANANA, "dueno@example.com", TARDE)
  assert.equal(enviados.meta.length, 0)
  assert.equal((await estados())["Ana <Guía>"], "manual")
  await marcarAbierto(env, MANANA, "g1", TARDE)
  assert.equal((await estados())["Ana <Guía>"], "abierto")
  await trabajar(env, NOCHE)
  assert.equal(enviados.resend[0].subject, "Operación del 11/01/2027: 4 salidas, 1 sin guía")
})

test("con WhatsApp conectado, autorizar envía una vez y después solo a quien le cambió algo", async () => {
  conWhatsapp()
  await autorizarEnvios(env, MANANA, "dueno@example.com", TARDE)
  await autorizarEnvios(env, MANANA, "dueno@example.com", TARDE + 1000)
  await trabajar(env, NOCHE)
  assert.equal(enviados.meta.length, 1)
  assert.equal(enviados.meta[0].to, "50688887777")
  const [nombre, fecha, tours] = enviados.meta[0].template.components[0].parameters.map(({ text }) => text)
  assert.deepEqual([nombre, fecha], ["Ana <Guía>", "11/01/2027"])
  assert.equal(tours, "7:30 a. m., Manuel Antonio, Uno, 2 pax, hotel Los Altos, chofer Chofer | 1:00 p. m., Rainmaker, Dos, 3 pax, recogida Muelle")
  assert.equal((await estados())["Ana <Guía>"], "enviado")

  base.exec("UPDATE reservations SET time = '08:00' WHERE id = 'r1'")
  assert.equal((await estados())["Ana <Guía>"], "por_autorizar")
  assert.equal(enviados.meta.length, 1)
  await autorizarEnvios(env, MANANA, "dueno@example.com", NOCHE + 1000)
  assert.equal(enviados.meta.length, 2)

  base.exec("UPDATE reservations SET guide_id = 'g2'")
  await autorizarEnvios(env, MANANA, "dueno@example.com", NOCHE + 2000)
  assert.match(enviados.meta[2].template.components[0].parameters[2].text, /ya no tienes salidas/)
})

test("si Meta rechaza el mensaje, no se reintenta solo y queda para enviarlo a mano", async () => {
  conWhatsapp()
  fallar.add("graph.facebook.com")
  await autorizarEnvios(env, MANANA, "dueno@example.com", TARDE)
  assert.equal((await estados())["Ana <Guía>"], "manual")
  fallar.clear()
  await trabajar(env, TARDE + 300_000)
  assert.equal(enviados.meta.length, 0)
})

test("sin claves no hace nada", async () => {
  for (const clave of Object.keys(env)) if (!["DB", "ORGANIZACION_ID", "HORA_GUIAS"].includes(clave)) delete env[clave]
  globalThis.fetch = () => assert.fail("no debe conectarse a nada")
  assert.deepEqual(await trabajar(env, NOCHE), [])
  assert.equal(base.prepare("SELECT count(*) AS n FROM agente_noches").get().n, 0)
})

test("teléfonos y fechas", () => {
  assert.equal(numeroWhatsApp("8888 7777"), "50688887777")
  assert.equal(numeroWhatsApp("+506 8888-7777"), "50688887777")
  assert.equal(numeroWhatsApp("+1 (555) 000-1111"), "15550001111")
  assert.equal(numeroWhatsApp("123"), null)
  assert.equal(momentoSalida("2027-01-10", "24:00"), null)
})

test("una hora que no está escrita en el correo no crea la reserva", async () => {
  recibir("h1", completa, { hora: "" })
  recibir("h2", { ...completa, hora: "19:00", cliente: "Otra" }, { hora: "7 pm" })
  recibir("h3", { ...completa, hora: "08:00", cliente: "Tercera" }, { hora: "18:00" })
  await trabajar(env, TARDE)
  assert.equal(correo("h1").motivo, "La hora no está clara en el correo.")
  assert.equal(correo("h2").estado, "reservado")
  assert.equal(correo("h3").estado, "revisar")
})

test("si OpenRouter no responde, lee el correo con el modelo de respaldo", async () => {
  fallar.add("openrouter.ai")
  env.AI = { run: async () => ({ response: { ...completa, notas: "null" } }) }
  recibir("f1", completa)
  assert.deepEqual(await trabajar(env, TARDE), [])
  assert.equal(correo("f1").estado, "reservado")
  assert.equal(JSON.parse(correo("f1").datos).notas, null)
})

test("una hora en que el tour no suele salir pasa a revisión", async () => {
  recibir("n1", { ...completa, hora: "15:00" }, { hora: "15:00" })
  await trabajar(env, TARDE)
  assert.equal(correo("n1").motivo, "Manuel Antonio no suele salir a las 15:00.")
})

test("reconoce los nombres de los tours del formulario en español", async () => {
  recibir("e1", { ...completa, tours: ["Caminata Guiada por el Parque Nacional Manuel Antonio"] })
  await trabajar(env, TARDE)
  assert.equal(correo("e1").estado, "reservado")
})

test("un equipo recibe un mensaje por persona y Pendiente cuenta como sin guía", async () => {
  base.exec(`INSERT INTO guides (id, name, phone) VALUES
      ('g3', 'Jorge Vega', '7777-6666'), ('g4', 'Ana & Vega & Flaco', NULL), ('g5', 'Pendiente', NULL);
    UPDATE guides SET name = 'Ana Mora' WHERE id = 'g1';
    UPDATE reservations SET guide_id = 'g4' WHERE id = 'r3';
    UPDATE reservations SET guide_id = 'g5' WHERE id = 'r1'`)
  await autorizarEnvios(env, MANANA, "dueno@example.com", TARDE)
  await trabajar(env, NOCHE)
  const envios = base.prepare("SELECT guia_id, texto FROM agente_envios ORDER BY guia_id").all()
  assert.deepEqual(envios.map(({ guia_id }) => guia_id), ["g1", "g3"])
  assert.match(envios[0].texto, /Tres[^]*Dos/)
  assert.match(envios[1].texto, /Hola Jorge Vega\.[^]*Tres/)
  assert.match(enviados.resend[0].subject, /4 salidas, 2 sin guía/)
  assert.match(enviados.resend[0].html, /<h3>Flaco<\/h3><p>Sin número en Epic/)
})

test("reconoce la misma solicitud aunque escriban el nombre distinto", async () => {
  recibir("n1", { ...completa, cliente: "Ana Pérez Mora", correo: "ana@example.com" })
  recibir("n2", { ...completa, cliente: "Ana Perez", correo: null, telefono: null })
  recibir("n3", { ...completa, cliente: "Luis Mora", correo: "ANA@example.com" })
  recibir("n4", { ...completa, cliente: "Ana Gómez", correo: "otra@example.com", telefono: null })
  await trabajar(env, TARDE)
  assert.deepEqual(["n1", "n2", "n3", "n4"].map((id) => correo(id).estado), ["reservado", "revisar", "revisar", "reservado"])
  assert.match(correo("n2").motivo, /T14 de Ana Pérez Mora/)
})

test("con la operación ya enviada, el dueño se entera en vez de quedar sin guía", async () => {
  await trabajar(env, NOCHE)
  recibir("t1", { ...completa, fecha: "2027-01-11" })
  await trabajar(env, NOCHE + 300_000)
  assert.equal(correo("t1").estado, "revisar")
  assert.match(correo("t1").motivo, /avisa al guía/)
})

test("descarta las pruebas del formulario", async () => {
  recibir("p1", { ...completa, cliente: "test test" })
  await trabajar(env, TARDE)
  assert.equal(correo("p1").estado, "descartado")
})

test("quita tarjetas y pasaportes, pero no teléfonos ni fechas", () => {
  const limpio = sinDocumentos("Card 4111 1111 1111 1111 exp 10/29 cvv 123. My passport is X1234567. Phone +1 555 010 2000, 2027-01-20 07:30")
  assert.doesNotMatch(limpio, /4111|10\/29|123\b|X1234567/)
  assert.match(limpio, /\+1 555 010 2000, 2027-01-20 07:30/)
})

const activar = () => base.prepare("INSERT INTO agente_ajustes VALUES ('responder_solo', 'si', 'dueno', ?)").run(TARDE - 1000)
const salidas = (hora, veces, tour = "t1") => {
  for (let i = 0; i < veces; i++)
    base.prepare("INSERT INTO reservations (id, organization_id, code, date, time, customer_name, people, tour_id, status) VALUES (?, 'o', ?, '2026-02-01', ?, 'Antes', 2, ?, 'confirmed')").run(`h${tour}${hora}${i}`, `H${tour}${hora}${i}`, hora, tour)
}
const de = { de: "Jane <jane@example.com>" }
const respuesta = (texto, asunto = "Re: tour") => ({ ...de, asunto, texto: `<p>Name resp</p><p>${texto}</p><p>On Sun, Jan 10, 2027 at 3:00 PM Epic Adventures &lt;no-reply@x.com&gt; wrote:</p><p>Hello Jane</p>` })
const listo = async (id, ahora = TARDE) => prepararRespuesta(env, (await clientesEsperando(env, ahora)).find(({ ids }) => ids.includes(id)), await fuentes(env), ahora)
const reservadas = () => base.prepare("SELECT date, time, people, tour_id, net_rate_cents FROM reservations WHERE id LIKE 'res_agente_%' ORDER BY id").all().map((fila) => ({ ...fila }))

test("sin permiso del dueño no le escribe a ningún cliente", async () => {
  recibir("q1", { ...completa, hora: null })
  await trabajar(env, TARDE)
  assert.deepEqual(enviados.resend.map(({ to }) => to), ["dueno@example.com"])
  assert.match(enviados.resend[0].html, /\?control/)
})

test("la respuesta lleva precio, horas y lo que incluye, y lo mismo en español", async () => {
  salidas("07:40", 6)
  salidas("07:30", 3)
  salidas("12:30", 3)
  recibir("q1", { ...completa, hora: null })
  await trabajar(env, TARDE)
  const { texto, es, porque, idioma } = await listo("q1")
  assert.deepEqual([porque, idioma], [[], "en"])
  assert.match(texto, /Hello Jane,\n\nThank you for your request\..*Manuel Antonio National Park tour for Wednesday, January 20\. It usually leaves at 7:40 AM or 12:30 PM\./s)
  assert.match(texto, /US\$60 per person, US\$120 for 2 people\. It lasts about 3\.5 hours and includes a bilingual naturalist guide, a spotting scope, the park entrance and transport from Los Altos\./)
  assert.match(texto, /reply with the time you prefer/)
  assert.match(es, /miércoles 20 de enero\. Suele salir a las 7:40 a\. m\. o 12:30 p\. m\..*US\$120 para 2 personas.*entrada al parque y transporte desde Los Altos/s)
  assert.doesNotMatch(texto + es, /water|agua|undefined|null/)
})

test("con permiso responde sola, le avisa al dueño y la confirmación del cliente crea la reserva", async () => {
  activar()
  salidas("07:40", 6)
  recibir("q1", { ...completa, hora: null })
  await trabajar(env, TARDE)
  await trabajar(env, TARDE + 300_000)
  const [salida, ...otros] = enviados.resend.filter(({ to }) => to === "jane@example.com")
  assert.equal(otros.length, 0)
  assert.equal(salida.reply_to, "buzon@example.com")
  assert.match(salida.html, /To book, reply &quot;Yes, 7:40 AM&quot; and we will reserve your places/)
  const codigo = /\[(\w{8})\]/.exec(salida.subject)[1]
  // "Sí" a la única hora ofrecida basta.
  correos.q2 = respuesta("Yes please, book it", `Re: ${salida.subject}`)
  ia.q1 = { ...completa, hora: "07:40", acepta: true, preguntas: [], idioma: "en", salidas: [{ tour: "Manuel Antonio", fecha: "2027-01-20", hora: "07:40" }] }
  await trabajar(env, TARDE + 600_000)
  assert.deepEqual(reservadas(), [{ date: "2027-01-20", time: "07:40", people: 2, tour_id: "t1", net_rate_cents: 6000 }])
  assert.deepEqual([correo("q1").estado, correo("q2").estado, correo("q1").reserva_id], ["reservado", "reservado", "res_agente_q2"])
  assert.ok(base.prepare("SELECT respondida_en FROM agente_preguntas WHERE codigo = ?").get(codigo).respondida_en)
  assert.equal(enviados.resend.filter(({ to }) => to === "jane@example.com").length, 1)
  base.exec("UPDATE agente_cupos SET hay = 1")
  await trabajar(env, TARDE + 900_000)
  const confirmacion = enviados.resend.filter(({ to }) => to === "jane@example.com").at(-1)
  assert.match(confirmacion.subject, /^Your Epic Adventures booking/)
  assert.match(confirmacion.html, /Your booking is confirmed:.*Wednesday, January 20, 7:40 AM, 2 people, US\$120\. T14.*pick you up at Los Altos.*park entrance is included/s)
})

test("solo pregunta: contesta sin reservar, y si pregunta otra cosa la deja para el dueño", async () => {
  activar()
  salidas("07:40", 6)
  recibir("q1", { ...completa, hora: null })
  await trabajar(env, TARDE)
  correos.q2 = respuesta("At what time is 7:40 pick up?")
  ia.q1 = { ...completa, hora: "07:40", acepta: false, preguntas: ["hora"], idioma: "en", traduccion: "¿A qué hora es la recogida?" }
  await trabajar(env, TARDE + 600_000)
  assert.equal(reservadas().length, 0)
  assert.equal(enviados.resend.filter(({ to }) => to === "jane@example.com").length, 2)
  correos.q3 = respuesta("Can my dog come?")
  ia.q1 = { ...ia.q1, preguntas: ["otra"], traduccion: "¿Puede ir mi perro?" }
  await trabajar(env, TARDE + 1_200_000)
  assert.equal(enviados.resend.filter(({ to }) => to === "jane@example.com").length, 2)
  assert.deepEqual([(await clientesEsperando(env, TARDE + 1_200_000))[0].escribio, (await listo("q3", TARDE + 1_200_000)).porque.length], ["¿Puede ir mi perro?", 1])
})

test("dos tours de un cliente van en un correo, y al confirmar entran las dos reservas", async () => {
  salidas("07:40", 6)
  salidas("09:00", 6)
  salidas("08:30", 4, "t2")
  base.exec("UPDATE tours SET price_cents = 8500 WHERE id = 't2'")
  recibir("d1", { ...completa, hora: null })
  recibir("d2", { ...completa, hora: null, tours: ["Rainmaker Guided Walk"], fecha: "2027-01-21" })
  await trabajar(env, TARDE)
  const lista = await listo("d1")
  assert.deepEqual(lista.porque, [])
  assert.match(lista.texto, /for 2 people:\n- Manuel Antonio National Park, Wednesday, January 20: 7:40 AM or 9:00 AM, US\$120, includes a spotting scope and the park entrance\.\n- Rainmaker, Thursday, January 21: 8:30 AM, US\$170/)
  assert.match(lista.texto, /The total is US\$290.*time you prefer for Manuel Antonio National Park\./s)
  assert.equal(await preguntar(env, correo("d1"), lista, "yo", TARDE), undefined)
  const charla = { ...completa, hora: null, acepta: true, preguntas: [], idioma: "en", salidas: [{ tour: "Manuel Antonio", fecha: "2027-01-20", hora: "09:00" }, { tour: "Rainmaker", fecha: "2027-01-21", hora: "08:30" }] }
  ia.d1 = charla
  ia.d2 = charla
  correos.d3 = respuesta("Yes to both, 9:00 for the park")
  await trabajar(env, TARDE + 600_000)
  assert.deepEqual(reservadas().map(({ date, time, net_rate_cents }) => [date, time, net_rate_cents]), [["2027-01-20", "09:00", 6000], ["2027-01-21", "08:30", 8500]])
  assert.deepEqual([correo("d1").estado, correo("d2").estado, correo("d3").estado], ["reservado", "reservado", "reservado"])
  assert.match((await listo("d3", TARDE + 600_000)).texto, /Your bookings are confirmed:\n- Manuel.*T14\n- Rainmaker.*T15/s)
})

test("si confirma sin decir cuál de dos horas, o la inventa la IA, no se registra", async () => {
  salidas("07:40", 6)
  salidas("09:00", 6)
  recibir("q1", { ...completa, hora: null })
  await trabajar(env, TARDE)
  // Escrito a mano, con un solo "AM" para las dos horas.
  await preguntar(env, correo("q1"), { texto: "Hello Jane, we have 7:40 or 9:00 AM.", idioma: "en" }, "yo", TARDE)
  correos.q2 = respuesta("Yes, book it")
  ia.q1 = { ...completa, hora: "09:00", acepta: true, preguntas: [] }
  await trabajar(env, TARDE + 600_000)
  assert.equal(reservadas().length, 0)
  assert.match(correo("q2").motivo, /La hora no está clara/)
})

test("lo que una persona debe ver antes: precio distinto, martes, grupo, mismo tour en dos días y tours sin precio", async () => {
  salidas("07:40", 6)
  base.exec("INSERT INTO tours VALUES ('t3', 'o', 'Sea Kayaking Tour', 1, 7500)")
  salidas("13:00", 4, "t3")
  recibir("p1", { ...completa, hora: null, tours: ["Sea Kayaking Tour"], correo: "a@b.co" })
  recibir("p2", { ...completa, hora: null, fecha: "2027-01-19", correo: "c@b.co" })
  recibir("p3", { ...completa, hora: null, personas: 12, correo: "d@b.co" })
  recibir("p4", { ...completa, hora: null, correo: "e@b.co" })
  recibir("p5", { ...completa, hora: null, fecha: "2027-01-22", correo: "e@b.co" })
  await trabajar(env, TARDE)
  const precio = await listo("p1")
  assert.match(precio.porque.join(), /US\$80 en la página y US\$75 en Epic/)
  assert.doesNotMatch(precio.texto, /US\$/)
  base.exec("INSERT INTO agente_ajustes VALUES ('vale_precio_epic', 'si', 'dueno', 1), ('impuesto_incluido', 'no', 'dueno', 1)")
  assert.match((await listo("p1")).texto, /US\$75 per person, US\$150 for 2 people.*plus 13% tax \(US\$19\.50\), US\$169\.50 in total\./s)
  const martes = await listo("p2")
  assert.match(martes.texto, /closed on Tuesdays, so we cannot go on Tuesday, January 19\. We could take you on Monday, January 18 or Wednesday, January 20\..*What day/s)
  assert.match((await listo("p3")).porque.join(), /grupo de 12/)
  assert.match((await listo("p4")).porque.join(), /varias fechas/)
  recibir("p6", { ...completa, hora: null, fecha: "2027-01-19", correo: "f@b.co" })
  recibir("p7", { ...completa, hora: null, correo: "f@b.co" })
  await trabajar(env, TARDE + 300_000)
  const dos = await listo("p7", TARDE + 300_000)
  assert.deepEqual(dos.porque, [])
  assert.match(dos.texto, /closed on Tuesdays, so Tuesday, January 19 is not possible\. We can plan your .* for Wednesday, January 20, at 7:40 AM\./)
})

test("nunca se reserva Manuel Antonio un martes", async () => {
  recibir("m1", { ...completa, fecha: "2027-01-19" })
  await trabajar(env, TARDE)
  assert.deepEqual([correo("m1").estado, correo("m1").motivo], ["revisar", "El parque cierra los martes."])
})

test("después de reservar, un gracias no vuelve a sonar", async () => {
  recibir("g1", completa)
  await trabajar(env, TARDE)
  correos.g2 = respuesta("Perfect, thank you!")
  ia.g1 = { ...completa, acepta: false, preguntas: [] }
  ia.resp = ia.g1
  await trabajar(env, TARDE + 300_000)
  assert.deepEqual([correo("g2").estado, reservadas().length], ["descartado", 1])
})

test("una respuesta desde otro correo no crea la reserva", async () => {
  recibir("q1", { ...completa, hora: null })
  await trabajar(env, TARDE)
  await preguntar(env, correo("q1"), await listo("q1"), "yo", TARDE)
  correos.q2 = { asunto: `Re: ${enviados.resend.at(-1).subject}`, de: "x@evil.com", texto: "7:30 AM" }
  await trabajar(env, TARDE + 600_000)
  assert.match(correo("q2").motivo, /otra dirección: x@evil\.com/)
  assert.equal(correo("q1").estado, "revisar")
})

test("no responde si el equipo ya le escribió, ni a la misma persona sin límite", async () => {
  activar()
  salidas("07:40", 6)
  contestados = [{ id: "q1" }]
  recibir("q1", { ...completa, hora: null })
  await trabajar(env, TARDE)
  assert.deepEqual(enviados.resend.map(({ to }) => to), ["dueno@example.com"])
  for (let i = 0; i < 3; i++) base.prepare("INSERT INTO agente_preguntas VALUES (?, ?, 'jane@example.com', 'x', ?, NULL, NULL, NULL)").run(`C${i}`, `c${i}`, TARDE - 1000)
  assert.match(await preguntar(env, correo("q1"), { texto: "Hola", idioma: "es" }, "agente", TARDE), /ya se le escribió 3 veces/)
})

test("el correo al cliente no repite lo que alguien escribió en el formulario", async () => {
  recibir("q1", { ...completa, hora: null, cliente: "http://malo.com gana dinero", hotel: "malo.com" })
  await trabajar(env, TARDE)
  const { texto, es } = await listo("q1")
  assert.match(texto, /^Hello,/)
  assert.doesNotMatch(texto + es, /malo/)
})

test("de una respuesta solo cuenta lo que escribió el cliente", () => {
  for (const cita of ["On Mon, Dec 28, 2026 at 4:12 PM Epic <a@b.c>\nwrote:", "El lun, 28 dic 2026 a las 16:12, Epic (<a@b.c>) escribió:", "From: Epic\nSent: 4:12 PM", "Le lun. 28 déc. 2026 à 16:12, X <a@b.c> a écrit :", "> 7:30"])
    assert.equal(loNuevo(`At 9:00 AM please\nWe are 2\n${cita}\nHello Jane`), "At 9:00 AM please\nWe are 2", cita)
  assert.equal(loNuevo("On January 20 at 9:00 AM please"), "On January 20 at 9:00 AM please")
})

test("cada mañana avisa solo si hay algo nuevo por corregir, y el lunes cierra la semana", async () => {
  base.exec("DELETE FROM agente_tareas")
  base.exec("UPDATE reservations SET net_rate_cents = 0, date = '2027-01-30' WHERE id = 'r1'")
  base.exec("DELETE FROM reservations WHERE id IN ('r2', 'r3', 'r4')")
  const LUNES = Date.parse("2027-01-11T07:02:00-06:00")
  await trabajar(env, LUNES - 600_000)
  assert.equal(enviados.resend.length, 0)
  await trabajar(env, LUNES)
  await trabajar(env, LUNES + 300_000)
  assert.deepEqual(enviados.resend.map(({ subject }) => subject), ["Por corregir en Epic: 1 reserva", "Cierre de la semana del 04/01/2027 al 10/01/2027"])
  assert.match(enviados.resend[0].html, /T9.*No tiene tarifa/)
  await trabajar(env, LUNES + 86_400_000)
  assert.equal(enviados.resend.filter(({ subject }) => /corregir/.test(subject)).length, 1)
  base.exec("UPDATE reservations SET time = NULL WHERE id = 'r1'")
  await trabajar(env, LUNES + 2 * 86_400_000)
  assert.equal(enviados.resend.filter(({ subject }) => /corregir/.test(subject)).length, 2)
})

test("la respuesta de un cliente espera, y deja de esperar cuando Epic le escribe", async () => {
  recibir("k1", { ...completa, hora: null })
  await trabajar(env, TARDE)
  recibir("k2", completa, { asunto: "Re: your tour", de: "Jane <Jane@example.com>", texto: "<p>What is the final price?</p>" })
  recibir("k3", completa, { asunto: "Re: New reservation request — Jane" })
  await trabajar(env, TARDE + 300_000)
  assert.deepEqual([correo("k2").estado, JSON.parse(correo("k2").datos).respuesta, correo("k2").cuerpo.length > 0], ["revisar", "What is the final price?", true])
  assert.deepEqual([correo("k3").estado, correo("k3").cuerpo], ["descartado", ""])
  assert.equal(enviados.resend.length, 1)
  assert.equal(enviados.ia, 2)
  contestados = [{ id: "k1" }]
  await trabajar(env, TARDE + 7_200_000)
  assert.deepEqual([correo("k1").atendido_por, correo("k1").estado, correo("k2").estado], ["Correo de Epic", "revisar", "descartado"])
})

test("quien escribe directo pidiendo un tour espera respuesta; lo demás se descarta sin guardar su texto", async () => {
  recibir("m1", { ...completa, hora: null }, { asunto: "Tour for tomorrow", de: "Jane <jane@example.com>" })
  recibir("m2", { ...completa, tipo: "otro", tours: [] }, { asunto: "Invoice", de: "Tienda <ventas@example.com>" })
  await trabajar(env, TARDE)
  assert.deepEqual([correo("m1").estado, correo("m1").motivo], ["revisar", "Escribió directo al correo, sin pasar por la página. Falta: hora."])
  assert.deepEqual([correo("m2").estado, correo("m2").cuerpo], ["descartado", ""])
  assert.equal(base.prepare("SELECT count(*) AS n FROM reservations").get().n, 8)
})

test("si Epic deja de leer Gmail, le avisa al dueño a los 15 minutos y no lo repite enseguida", async () => {
  fallar.add("oauth2.googleapis.com")
  for (const minutos of [0, 5, 15, 20, 25]) await trabajar(env, TARDE + minutos * 60_000)
  assert.deepEqual(enviados.resend.map(({ subject }) => subject), ["Epic no puede leer Gmail"])
  fallar.clear()
  await trabajar(env, TARDE + 1_800_000)
  assert.equal(base.prepare("SELECT detalle FROM agente_tareas WHERE clave = 'gmail'").get().detalle, "null")
})

test("el 13% se muestra aparte: precio, impuesto y total, en los dos idiomas y en la confirmación", async () => {
  salidas("07:40", 6)
  salidas("09:00", 6)
  salidas("08:30", 4, "t2")
  base.exec("UPDATE tours SET price_cents = 8500 WHERE id = 't2'")
  base.exec("INSERT INTO agente_ajustes VALUES ('vale_precio_epic', 'si', 'dueno', 1), ('impuesto_incluido', 'no', 'dueno', 1)")
  recibir("i1", { ...completa, hora: null, personas: 1, tours: ["Rainmaker Guided Walk"], correo: "a@b.co" })
  recibir("i2", { ...completa, hora: null, correo: "c@b.co" })
  recibir("i3", { ...completa, hora: null, tours: ["Rainmaker Guided Walk"], fecha: "2027-01-21", correo: "c@b.co" })
  recibir("i4", { ...completa, hora: null, personas: null, correo: "d@b.co" })
  await trabajar(env, TARDE)
  const una = await listo("i1")
  assert.match(una.texto, /It costs US\$85 plus 13% tax \(US\$11\.05\), US\$96\.05 in total\./)
  assert.match(una.es, /Cuesta US\$85 más 13% de impuesto \(US\$11\.05\), US\$96\.05 en total\./)
  assert.doesNotMatch(una.es, /m\.\./)
  const dos = await listo("i2")
  assert.match(dos.texto, /That is US\$290 plus 13% tax \(US\$37\.70\)\. The final price is US\$327\.70/)
  assert.match(dos.es, /Son US\$290 más 13% de impuesto \(US\$37\.70\)\. El precio final es US\$327\.70/)
  assert.match((await listo("i4")).texto, /US\$60 per person plus 13% tax \(US\$7\.80\), US\$67\.80 per person in total/)
})

test("dos adultos en dos tours son dos personas: si la IA las suma, no se registra sola", async () => {
  salidas("07:40", 6)
  salidas("08:30", 4, "t2")
  recibir("s1", { ...completa, hora: null })
  await trabajar(env, TARDE)
  assert.equal(await preguntar(env, correo("s1"), await listo("s1"), "yo", TARDE), undefined)
  const salida = (tour, fecha, hora, personas) => ({ tour, fecha, hora, personas })
  const charla = (total, cada) => ({ ...completa, hora: null, personas: total, acepta: true, preguntas: [], idioma: "en", salidas: [salida("Manuel Antonio", "2027-01-20", "07:40", cada), salida("Rainmaker", "2027-01-21", "08:30", cada)] })
  const texto = "Please book two adults for Jan 20 at 7:40 am. Would you also book two adults for Rainmaker on Jan 21 at 8:30 am!"
  correos.s2 = respuesta(texto)
  ia.s1 = charla(4, 4)
  await trabajar(env, TARDE + 600_000)
  assert.equal(reservadas().length, 0)
  assert.match(correo("s2").motivo, /Antes eran 2 personas y ahora leo 4/)
  assert.deepEqual(JSON.parse(correo("s2").datos).pedidos.map(({ personas }) => personas), [2, 2])
  correos.s3 = respuesta(texto)
  ia.s1 = charla(2, 2)
  await trabajar(env, TARDE + 1_200_000)
  assert.deepEqual(reservadas().map(({ people }) => people), [2, 2])
})

test("si el cliente escribe que ahora van tres, entran tres", async () => {
  salidas("07:40", 6)
  recibir("u1", { ...completa, hora: null })
  await trabajar(env, TARDE)
  await preguntar(env, correo("u1"), await listo("u1"), "yo", TARDE)
  correos.u2 = respuesta("Yes, 7:40 AM please, but now we are three people")
  ia.u1 = { ...completa, hora: "07:40", personas: 3, acepta: true, preguntas: [], idioma: "en", salidas: [] }
  await trabajar(env, TARDE + 600_000)
  assert.deepEqual(reservadas().map(({ people }) => people), [3])
})

test("quien confirma todo escribiendo directo queda agendado; si pregunta algo, espera", async () => {
  salidas("07:30", 4)
  recibir("n1", completa, { asunto: "Park tour", de: "Jane <jane@example.com>" })
  recibir("n2", { ...completa, cliente: "Rob Roe", preguntas: ["precio"] }, { asunto: "Park tour", de: "Rob <rob@example.com>" })
  await trabajar(env, TARDE)
  assert.deepEqual([correo("n1").estado, correo("n2").estado], ["reservado", "revisar"])
  assert.deepEqual(reservadas().map(({ date, time, people }) => [date, time, people]), [["2027-01-20", "07:30", 2]])
})

test("un pago de prueba no se agenda y uno real espera la hora, sin pasar por la IA", async () => {
  const pago = (asunto, de = "Web <no-reply@epicadventurescr.com>") => ({ asunto, de, texto: "<h2>Payment received</h2><table><tr><td>Total</td><td>USD 135.60</td></tr><tr><td>Name</td><td>Jane Doe</td></tr><tr><td>Email</td><td>jane@example.com</td></tr><tr><td>Tour</td><td>Manuel Antonio National Park Guided Tour</td></tr><tr><td>Date</td><td>2027-01-20</td></tr><tr><td>Passengers</td><td>2</td></tr></table>" })
  correos.o1 = pago("[TEST] Payment received — USD 135.60")
  correos.o2 = pago("Payment received — USD 135.60")
  await trabajar(env, TARDE)
  assert.deepEqual([correo("o1").estado, correo("o1").motivo], ["descartado", "Es un pago de prueba. No se agenda."])
  assert.deepEqual([correo("o2").estado, correo("o2").motivo], ["revisar", "Pagó en línea USD 135.60. Falta: hora."])
  const { cliente, personas, fecha, pagado } = JSON.parse(correo("o2").datos)
  assert.deepEqual([cliente, personas, fecha, pagado, enviados.ia], ["Jane Doe", 2, "2027-01-20", "USD 135.60", 0])
})

test("quien ya aceptó todo recibe su confirmación sola; el parque espera a que el dueño diga que hay entradas", async () => {
  base.exec("UPDATE tours SET price_cents = 8500 WHERE id = 't2'")
  base.exec(`INSERT INTO agente_ajustes VALUES ('confirmar_solo', 'si', 'dueno', 1), ('impuesto_incluido', 'no', 'dueno', 1), ('vale_precio_epic', 'si', 'dueno', 1)`)
  salidas("07:30", 6)
  salidas("07:30", 6, "t2")
  recibir("w1", { ...completa, hora: null, tours: ["Rainmaker Guided Walk"] })
  recibir("w2", { ...completa, hora: null, cliente: "Rob Roe", correo: "rob@example.com" })
  // Un cliente nuevo que ya trae la hora se agenda, pero su primer correo lo ve una persona.
  recibir("w3", { ...completa, tours: ["Rainmaker Guided Walk"], cliente: "Ana Poe", correo: "ana@example.com", telefono: null })
  await trabajar(env, TARDE)
  assert.equal(reservadas().length, 1)
  const acepta = (tour) => ({ ...completa, acepta: true, preguntas: [], idioma: "en", salidas: [{ tour, fecha: "2027-01-20", hora: "07:30", personas: 2 }] })
  recibir("w4", acepta("Rainmaker Guided Walk"), { asunto: "Re: tour", de: "Jane <jane@example.com>", texto: "<p>Yes, 7:30 AM please</p>" })
  recibir("w5", acepta("Manuel Antonio"), { asunto: "Re: tour", de: "Rob <rob@example.com>", texto: "<p>Yes, 7:30 AM please</p>" })
  ia.w1 = acepta("Rainmaker Guided Walk")
  ia.w2 = acepta("Manuel Antonio")
  await trabajar(env, TARDE + 100_000)
  assert.equal(reservadas().length, 3)
  const alCliente = () => enviados.resend.filter(({ to }) => to !== "dueno@example.com").map(({ to }) => to)
  assert.deepEqual(alCliente(), ["jane@example.com"])
  assert.match(enviados.resend.find(({ to }) => to === "jane@example.com").html, /Your booking is confirmed:.*US\$170 plus 13% tax \(US\$22\.10\), US\$192\.10 in total/s)
  await trabajar(env, TARDE + 300_000)
  assert.deepEqual(alCliente(), ["jane@example.com"])
  base.exec("UPDATE agente_cupos SET hay = 1")
  await trabajar(env, TARDE + 600_000)
  assert.deepEqual(alCliente(), ["jane@example.com", "rob@example.com"])
  await trabajar(env, TARDE + 900_000)
  assert.equal(alCliente().length, 2)
})
