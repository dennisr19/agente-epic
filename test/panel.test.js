import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { beforeEach, test } from "node:test"
import { atender, ejecutar } from "../src/panel/api.js"
import { aprobar, deshacer, historial } from "../src/panel/cambios.js"
import { cargarCatalogos } from "../src/panel/catalogo.js"
import { completarPagos } from "../src/panel/cuentas.js"
import { guardarEntradas, leerPasaporte, marcarCompra, verEntradas } from "../src/panel/entradas.js"
import { autorizarOperacion, guardarOperacion, verOperacion } from "../src/panel/operacion.js"
import { normalizarHora } from "../src/panel/valores.js"
import { d1 } from "./d1.js"

const CATALOGO = "id TEXT PRIMARY KEY, organization_id TEXT, name TEXT, active INTEGER DEFAULT 1, updated_at INTEGER"
const ESQUEMA = `
CREATE TABLE tours (${CATALOGO}, description TEXT, price_cents INTEGER DEFAULT 0, kind TEXT, includes_meals INTEGER DEFAULT 0);
CREATE TABLE guides (${CATALOGO}, phone TEXT, email TEXT);
CREATE TABLE drivers (${CATALOGO}, phone TEXT, license TEXT);
CREATE TABLE hotels (${CATALOGO}, phone TEXT, address TEXT, email TEXT);
CREATE TABLE agents (${CATALOGO}, phone TEXT, company TEXT, email TEXT);
CREATE TABLE reservation_tickets (id TEXT PRIMARY KEY, reservation_id TEXT, passport TEXT, name TEXT, kind TEXT);
CREATE TABLE meal_options (${CATALOGO});
CREATE TABLE reservations (id TEXT PRIMARY KEY, organization_id TEXT, code TEXT, date TEXT, time TEXT,
  customer_name TEXT, people INTEGER, tour_id TEXT, hotel_id TEXT, pickup_point TEXT, driver_id TEXT, guide_id TEXT,
  agent_id TEXT, net_rate_cents INTEGER DEFAULT 0, deposit_cents INTEGER DEFAULT 0, note TEXT, payment_pending INTEGER DEFAULT 0,
  ticket_count INTEGER DEFAULT 0, status TEXT DEFAULT 'confirmed', guide_paid_at INTEGER, agent_commission_paid_at INTEGER, updated_at INTEGER,
  UNIQUE (organization_id, code));
INSERT INTO tours (id, organization_id, name) VALUES ('t1','o','Manuel Antonio'), ('t2','o','Kayak al Manglar'), ('t3','o','Manuel Antonio Privado');
INSERT INTO guides (id, organization_id, name, phone) VALUES
  ('g1','o','César Ríos','88887777'), ('g2','o','Jorge Conejo',NULL), ('g3','o','Cesar & Conejo',NULL), ('g4','o','Pendiente',NULL);
INSERT INTO drivers (id, organization_id, name) VALUES ('d1','o','Ana Mora');
INSERT INTO hotels (id, organization_id, name) VALUES ('h1','o','The Falls');
INSERT INTO agents (id, organization_id, name) VALUES ('a1','o','César Córdoba'), ('a2','o','Los Altos');`

const AHORA = Date.parse("2027-01-10T15:00:00-06:00")
const YO = "yo@epic.test"
let base, env, catalogos

const reserva = (id, code, date, time, cliente, people, extra = {}) => {
  const fila = { id, organization_id: "o", code, date, time, customer_name: cliente, people, tour_id: "t1", net_rate_cents: 6000, ...extra }
  const columnas = Object.keys(fila)
  base.prepare(`INSERT INTO reservations (${columnas}) VALUES (${columnas.map(() => "?")})`).run(...Object.values(fila))
}
const una = (id) => base.prepare("SELECT * FROM reservations WHERE id = ?").get(id)
const pedir = async (plan) => ejecutar(env, await cargarCatalogos(env), plan, YO, AHORA)
const cambiar = (accion, resto) => pedir({ intencion: "cambiar", cambios: [{ accion, ...resto }] })
const campos = (datos) => Object.entries(datos).map(([campo, valor]) => ({ campo, valor }))

beforeEach(async () => {
  base = new DatabaseSync(":memory:")
  base.exec(ESQUEMA)
  base.exec(readFileSync(new URL("../migrations/0001_agente.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0002_panel.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0003_autorizar.sql", import.meta.url), "utf8"))
  base.exec(readFileSync(new URL("../migrations/0004_entradas.sql", import.meta.url), "utf8"))
  env = { DB: d1(base), ORGANIZACION_ID: "o" }
  reserva("v1", "T1", "2027-01-02", "07:30", "Vieja Uno", 2, { guide_id: "g1", agent_id: "a2" })
  reserva("v2", "T2", "2027-01-02", "07:30", "Vieja Dos", 3, { guide_id: "g1" })
  reserva("v3", "T3", "2027-01-03", "07:30", "Vieja Tres", 4, { guide_id: "g3" })
  reserva("v4", "T4", "2027-01-04", "09:00", "Vieja Cuatro", 1, { guide_id: "g2", tour_id: "t2" })
  reserva("f1", "T9", "2027-01-12", "07:30", "Juan Pérez", 2)
  reserva("f2", "T10", "2027-01-12", "07:30", "Laura Soto", 3, { guide_id: "g4" })
  reserva("f3", "T11", "2027-01-12", "08:30", "Marta Gil", 2, { tour_id: "t3" })
  catalogos = await cargarCatalogos(env)
})

test("propone un cambio, lo guarda solo al aprobarlo y lo deshace", async () => {
  const { propuesta } = await cambiar("cambiar_reservas", {
    filtro: { cliente: "juan perez" },
    campos: campos({ fecha: "+1", hora: "2pm", personas: 4, guia: "jorge", nota_agregar: "Vegetariano" }),
  })
  assert.equal(una("f1").people, 2)
  assert.deepEqual(propuesta.operaciones[0].lineas.map(({ campo, despues }) => [campo, despues]), [
    ["Fecha", "13/01/2027"], ["Hora", "14:00"], ["Personas", "4"], ["Guía", "Jorge Conejo"], ["Nota", "Vegetariano"],
  ])
  await aprobar(env, { id: propuesta.id }, YO, AHORA + 1000)
  assert.deepEqual([una("f1").date, una("f1").time, una("f1").people, una("f1").guide_id], ["2027-01-13", "14:00", 4, "g2"])
  await assert.rejects(aprobar(env, { id: propuesta.id }, YO, AHORA), /ya se guardó/)
  assert.equal((await historial(env))[0].estado, "guardado")
  await deshacer(env, { id: propuesta.id }, AHORA + 2000)
  assert.deepEqual([una("f1").date, una("f1").time, una("f1").people, una("f1").guide_id, una("f1").note], ["2027-01-12", "07:30", 2, null, null])
})

test("no pisa lo que otra persona cambió mientras tanto ni acepta la aprobación de otro", async () => {
  const { propuesta } = await cambiar("cambiar_reservas", { filtro: { codigos: ["9"] }, campos: campos({ personas: 5 }) })
  await assert.rejects(aprobar(env, { id: propuesta.id }, "otra@epic.test", AHORA), /No encontré/)
  await assert.rejects(aprobar(env, { id: propuesta.id }, YO, AHORA + 2 * 3600_000), /más de una hora/)
  base.exec("UPDATE reservations SET people = 6 WHERE id = 'f1'")
  await assert.rejects(aprobar(env, { id: propuesta.id }, YO, AHORA), /Alguien cambió/)
  assert.equal(una("f1").people, 6)
})

test("se puede aprobar solo una parte", async () => {
  const { propuesta } = await cambiar("cambiar_reservas", { filtro: { desde: "2027-01-12", hasta: "2027-01-12" }, campos: campos({ chofer: "ana" }) })
  assert.equal(propuesta.operaciones.length, 3)
  await aprobar(env, { id: propuesta.id, incluidos: [1] }, YO, AHORA)
  assert.deepEqual(["f1", "f2", "f3"].map((id) => una(id).driver_id), ["d1", null, null])
})

test("crea una reserva con el siguiente código y la tarifa habitual, y avisa de lo que falta", async () => {
  await assert.rejects(cambiar("crear_reserva", { campos: campos({ cliente: "Eva", tour: "Manuel Antonio" }) }), /me falta: fecha, hora, personas/)
  for (const n of [1, 2, 3]) reserva(`h${n}`, `T2${n}`, "2027-01-05", "07:30", `H${n}`, 2, { hotel_id: "h1", net_rate_cents: 5500 })
  const { propuesta } = await cambiar("crear_reserva", {
    campos: campos({ cliente: "Juan Perez", tour: "Manuel Antonio", fecha: "2027-01-12", hora: "07:30", personas: "2", hotel: "falls" }),
  })
  assert.match(propuesta.operaciones[0].avisos.join(" "), /Ya hay una reserva de Juan Pérez.*tarifa habitual.*\$55/)
  const { texto } = await aprobar(env, { id: propuesta.id }, YO, AHORA)
  assert.match(texto, /T24/)
  const nueva = base.prepare("SELECT * FROM reservations WHERE code = 'T24'").get()
  assert.deepEqual([nueva.net_rate_cents, nueva.hotel_id, nueva.payment_pending], [5500, "h1", 1])
  await deshacer(env, { id: propuesta.id }, AHORA)
  assert.equal(una(nueva.id).status, "cancelled")
})

test("rechaza valores dudosos en vez de adivinarlos", async () => {
  const f9 = { filtro: { codigos: ["T9"] } }
  await assert.rejects(cambiar("cambiar_reservas", { ...f9, campos: campos({ hora: "7" }) }), /No entendí el valor de hora/)
  await assert.rejects(cambiar("cambiar_reservas", { ...f9, campos: campos({ fecha: "2027-02-30" }) }), /fecha/)
  await assert.rejects(cambiar("cambiar_reservas", { ...f9, campos: campos({ tarifa: "30000 colones" }) }), /en dólares/)
  await assert.rejects(cambiar("cambiar_reservas", { ...f9, campos: campos({ nota: "Visa 4111 1111 1111 1111" }) }), /tarjeta/)
  await assert.rejects(cambiar("cambiar_reservas", { ...f9, campos: campos({ organization_id: "x" }) }), /No puedo cambiar/)
  await assert.rejects(cambiar("cambiar_reservas", { filtro: { cliente: "" }, campos: campos({ estado: "cancelled" }) }), /Qué reserva/)
  await assert.rejects(cambiar("cambiar_reservas", { ...f9, campos: campos({ tour: "manuel" }) }), (error) => error.opciones.length === 2)
  assert.deepEqual(["7:30", "2pm", "12 am", "19:05", "7", "25:00"].map(normalizarHora), ["07:30", "14:00", "00:00", "19:05", null, null])
})

test("agrega y cambia guías sin duplicarlos", async () => {
  const { propuesta } = await cambiar("crear_registro", { catalogo: "guia", nombre: "Pedro Mora", campos: campos({ telefono: "8888 1234" }) })
  await aprobar(env, { id: propuesta.id }, YO, AHORA)
  assert.equal(base.prepare("SELECT phone FROM guides WHERE name = 'Pedro Mora'").get().phone, "8888 1234")
  await assert.rejects(cambiar("crear_registro", { catalogo: "guia", nombre: "pedro mora", campos: [{ campo: "correo", valor: "a@b.co" }] }), /Ya existe/)
  const segunda = await cambiar("cambiar_registro", { catalogo: "guia", nombre: "pedro", campos: campos({ activo: "no" }) })
  await aprobar(env, { id: segunda.propuesta.id }, YO, AHORA)
  assert.equal(base.prepare("SELECT active FROM guides WHERE name = 'Pedro Mora'").get().active, 0)
})

test("no inventa cuánto se debe: pide el pago y después suma en dólares por salida", async () => {
  const antes = await pedir({ intencion: "deuda", nombre: "cesar", catalogo: "guia" })
  assert.match(antes.bloques[0].texto, /no cuánto se le paga/)
  const { propuesta } = await cambiar("regla_pago", { catalogo: "guia", nombre: "cesar rios", campos: campos({ modo: "salida", valor: 50 }) })
  await aprobar(env, { id: propuesta.id }, YO, AHORA)
  const despues = await pedir({ intencion: "deuda", nombre: "cesar", catalogo: "guia" })
  // Dos reservas de la misma salida se pagan una vez. La del equipo no se suma sin saber cómo se reparte.
  assert.match(despues.bloques[0].texto, /A César Ríos se le deben \$50 como guía/)
  assert.match(despues.bloques[1].texto, /Cesar & Conejo tiene sin pagar/)
  const pago = await cambiar("marcar_pago", { catalogo: "guia", nombre: "cesar rios", filtro: {}, campos: campos({ pagado: "si" }) })
  await aprobar(env, { id: pago.propuesta.id }, YO, AHORA)
  assert.equal(una("v1").guide_paid_at, AHORA)
  const queda = await pedir({ intencion: "deuda", nombre: "cesar rios" })
  assert.deepEqual(queda.bloques.map(({ texto }) => texto.split(" tiene")[0]), ["Cesar & Conejo"])
  assert.match((await pedir({ intencion: "deuda", nombre: "pendiente", hasta: "2027-01-05" })).texto, /no hay nada pendiente/)
})

test("suma la comisión de un agente por porcentaje y busca en guías y agentes si no dicen cuál", async () => {
  const { propuesta } = await cambiar("regla_pago", { catalogo: "agente", nombre: null, campos: campos({ modo: "porcentaje", valor: "10%" }) })
  await aprobar(env, { id: propuesta.id }, YO, AHORA)
  assert.match((await pedir({ intencion: "deuda", nombre: "los altos" })).bloques[0].texto, /\$12 de comisión/)
  const todos = await pedir({ intencion: "deuda", nombre: null })
  assert.match(todos.bloques[1].texto, /A los agentes se les deben \$12/)
})

test("propone un guía libre por salida y guarda solo lo aprobado", async () => {
  const { salidas, guias } = await verOperacion(env, catalogos, "2027-01-12", AHORA)
  assert.deepEqual(guias.map(({ nombre }) => nombre), ["César Ríos", "Cesar & Conejo", "Jorge Conejo"].sort())
  assert.deepEqual(salidas.map(({ tour, personas, guia, asignado }) => [tour, personas, guia, asignado]), [
    ["Manuel Antonio", 5, "g1", false],
    ["Manuel Antonio Privado", 2, null, false],
  ])
  const asignaciones = salidas[0].reservas.map(({ id }) => ({ id, guia: "g1", chofer: null, antes: { guia: null, chofer: null } }))
  const { texto } = await guardarOperacion(env, catalogos, { fecha: "2027-01-12", asignaciones }, YO, AHORA)
  assert.match(texto, /guardada/)
  assert.deepEqual(["f1", "f2", "f3"].map((id) => una(id).guide_id), ["g1", "g1", null])
  await assert.rejects(guardarOperacion(env, catalogos, { fecha: "2027-01-12", asignaciones }, YO, AHORA), /Alguien cambió/)
  const [cambio] = await historial(env)
  assert.equal(cambio.resumen, "Operación del 12/01/2027: 2 reservas")
  await deshacer(env, { id: cambio.id }, AHORA)
  assert.deepEqual([una("f1").guide_id, una("f2").guide_id], [null, "g4"])
})

test("las rutas exigen sesión de Epic, la misma organización y el mismo sitio", async () => {
  const epic = (user) => ({ fetch: async () => Response.json(user && { user }) })
  const post = (cabeceras) =>
    new Request("https://epic.test/api/agente/chat", { method: "POST", body: '{"mensajes":[]}', headers: { "Content-Type": "application/json", ...cabeceras } })
  const propio = { origin: "https://epic.test" }
  const dueno = { email: YO, organizationId: "o" }
  assert.equal((await atender(epic(dueno), env, post({ origin: "https://otro.test" }), {}, {})).status, 403)
  assert.equal((await atender(epic(null), env, post(propio), {}, {})).status, 401)
  assert.equal((await atender(epic({ ...dueno, organizationId: "x" }), env, post(propio), {}, {})).status, 401)
  assert.equal((await (await atender(epic(dueno), env, post(propio), {}, {})).json()).aviso, "Escribe qué necesitas.")
  assert.equal((await atender(epic(dueno), env, new Request("https://epic.test/api/agente/nada"), {}, {})).status, 404)
})

test("el chat oculta tarjetas al modelo y ejecuta su plan", async () => {
  let recibido
  env.AI = { run: async (_modelo, { messages }) => ((recibido = messages.at(-1).content), { response: '{"intencion":"buscar_reservas","filtro":{"cliente":"laura"}}' }) }
  const epic = { fetch: async () => Response.json({ user: { email: YO, organizationId: "o" } }) }
  const respuesta = await atender(epic, env, new Request("https://epic.test/api/agente/chat", {
    method: "POST", headers: { "Content-Type": "application/json", origin: "https://epic.test" },
    body: JSON.stringify({ mensajes: [{ rol: "usuario", texto: "busca a laura 4111 1111 1111 1111" }] }),
  }), {}, {})
  assert.match(recibido, /laura \[número oculto\]/)
  assert.equal((await respuesta.json()).tabla.filas[0][3], "Laura Soto")
})

test("si varias reservas tienen el mismo nombre, hay que marcar cuál", async () => {
  reserva("f4", "T12", "2027-01-20", "07:30", "Juan Pérez", 2)
  const { propuesta } = await cambiar("cambiar_reservas", { filtro: { cliente: "juan" }, campos: campos({ estado: "cancelled" }) })
  assert.deepEqual(propuesta.operaciones.map(({ elegir }) => elegir), [true, true])
  await assert.rejects(aprobar(env, { id: propuesta.id, incluidos: [] }, YO, AHORA), /No elegiste/)
})

test("un nombre suelto es la persona y no sus equipos", async () => {
  const { propuesta } = await cambiar("regla_pago", { catalogo: "guia", nombre: "Cesar", campos: campos({ modo: "salida", valor: 50 }) })
  assert.equal(propuesta.operaciones[0].titulo, "Pago a César Ríos")
  const equipo = await cambiar("regla_pago", { catalogo: "guia", nombre: "Cesar & Conejo", campos: campos({ modo: "salida", valor: 80 }) })
  assert.equal(equipo.propuesta.operaciones[0].titulo, "Pago a Cesar & Conejo")
})

test("completa de quién es el pago y qué período se pidió", () => {
  const deuda = completarPagos(catalogos, { intencion: "deuda", catalogo: null, desde: null }, "¿Cuánta comisión se debe este mes?", AHORA)
  assert.deepEqual([deuda.catalogo, deuda.desde], ["agente", "2027-01-01"])
  const regla = (nombre, texto) =>
    completarPagos(catalogos, { intencion: "cambiar", cambios: [{ accion: "regla_pago", nombre }] }, texto, AHORA).cambios[0].catalogo
  assert.equal(regla("Los Altos", "Los Altos gana 10%"), "agente")
  assert.equal(regla("Jorge", "a Jorge 50 por salida"), "guia")
  const hotel = { intencion: "cambiar", cambios: [{ accion: "regla_pago", catalogo: "hotel", nombre: "Los Altos" }] }
  assert.equal(completarPagos(catalogos, hotel, "Los Altos gana 10% de comisión", AHORA).cambios[0].catalogo, "agente")
  assert.equal(regla("César", "a César 50 por salida"), null)
})

test("sin ninguna regla de pago no dice que se deben cero dólares", async () => {
  const { bloques } = await pedir({ intencion: "deuda" })
  for (const { texto } of bloques) assert.doesNotMatch(texto, /\$0/)
})

test("un pago sin nombre no se aplica a todos si nadie lo dijo", () => {
  const regla = (texto) =>
    completarPagos(catalogos, { intencion: "cambiar", cambios: [{ accion: "regla_pago", campos: campos({ modo: "porcentaje", valor: 10, tour: "Caminata en los altos" }) }] }, texto, AHORA).cambios[0]
  const altos = regla("Los Altos gana 10% de comisión")
  assert.deepEqual([altos.catalogo, altos.nombre, altos.campos.length], ["agente", "Los Altos", 2])
  assert.equal(regla("A todos los agentes les damos 10%").nombre, undefined)
  assert.throws(() => regla("gana 10%"), /A quién/)
})

test("solo el dueño autoriza, y solo lo que tiene en pantalla", async () => {
  env.CORREO_DUENO = "Dueno@epic.test"
  const fecha = "2027-01-12"
  const { salidas } = await verOperacion(env, catalogos, fecha, AHORA)
  const asignaciones = salidas.flatMap(({ guia, reservas }) => reservas.map(({ id }) => ({ id, guia, chofer: null })))
  await assert.rejects(autorizarOperacion(env, catalogos, { fecha, asignaciones }, YO, AHORA), /Solo el dueño/)
  await assert.rejects(autorizarOperacion(env, catalogos, { fecha, asignaciones: asignaciones.slice(1) }, "dueno@epic.test", AHORA), /Entró otra/)
  await assert.rejects(autorizarOperacion(env, catalogos, { fecha: "2027-01-02", asignaciones: [] }, "dueno@epic.test", AHORA), /ya pasó/)
  assert.equal(una("f1").guide_id, null)
  const { autorizada, envios } = await autorizarOperacion(env, catalogos, { fecha, asignaciones }, "dueno@epic.test", AHORA)
  assert.equal(autorizada.usuario, "dueno@epic.test")
  assert.deepEqual(envios.map(({ guia, estado }) => [guia, estado]), [["César Ríos", "manual"]])
  assert.match(envios[0].texto, /07:30, Manuel Antonio, Juan Pérez, 2 pax\n/)
})

const FOTO = "data:image/jpeg;base64,AAAA"
const leido = {
  mrz1: "P<GBRMCALLISTER<OBRIEN<<SAOIRSE<JANE<<<<<<<<", mrz2: "GB70810421GBR8812038F3106176<<<<<<<<<08",
  apellidos: "McAllister O'Brien", nombres: "Saoirse Jane", numero: "GB7081042", nacionalidad: "GBR", nacimiento: "1988-12-03", vence: "2031-06-17",
}
const leer = (cambios = {}) => {
  env.AI = { run: async () => ({ response: `\`\`\`json\n${JSON.stringify({ ...leido, ...cambios })}\n\`\`\`` }) }
  return leerPasaporte(env, { imagen: FOTO, reserva: "f1" }, AHORA).then(({ entrada }) => entrada)
}

test("lee un pasaporte y lo comprueba con sus propios dígitos", async () => {
  assert.deepEqual(await leer(), {
    nombre: "Saoirse Jane McAllister O'Brien", pasaporte: "GB7081042", nacionalidad: "GBR", nacimiento: "1988-12-03", avisos: [], tipo: "adulto",
  })
  // Lo impreso se leyó mal: manda la línea que cuadra.
  assert.equal((await leer({ numero: "GB7O81042" })).pasaporte, "GB7081042")
  const dudoso = await leer({ mrz2: "GB70810431GBR8812038F3106176<<<<<<<<<08", numero: "GB7081043" })
  assert.match(dudoso.avisos.join(), /No pude comprobar el número/)
  assert.match((await leer({ nombres: "Sara Jane" })).avisos.join(), /Compara el nombre/)
  assert.match((await leer({ mrz2: "GB70810421GBR8812038F2606170<<<<<<<<<08", vence: "2026-06-17" })).avisos.join(), /vencido/)
  await assert.rejects(leer(Object.fromEntries(Object.keys(leido).map((clave) => [clave, null]))), /No pude leer ese pasaporte/)
  await assert.rejects(leerPasaporte(env, { imagen: "https://x.test/a.jpg", reserva: "f1" }, AHORA), /Sube una foto/)
  assert.equal(base.prepare("SELECT COUNT(*) n FROM agente_entradas").get().n, 0)
})

test("guarda los pasajeros en la reserva, sin repetir, y anota la compra", async () => {
  const lista = [
    { nombre: "Saoirse Jane", pasaporte: "gb7081042", tipo: "adulto", nacionalidad: "GBR", nacimiento: "1988-12-03" },
    { nombre: "Tom Jane", pasaporte: "GB1111111", tipo: "niño" },
  ]
  const guardar = (entradas, version = una("f1").updated_at) => guardarEntradas(env, catalogos, { reserva: "f1", version, entradas }, AHORA)
  await assert.rejects(guardar([lista[0], lista[0]]), /dos veces/)
  await assert.rejects(guardar([{ nombre: "Ana" }]), /Revisa el pasaporte/)
  await assert.rejects(guardar(lista, 5), /cambió mientras tanto/)
  await assert.rejects(marcarCompra(env, catalogos, { reserva: "f1", comprada: true }, YO, AHORA), /Primero guarda/)
  const { reservas } = await guardar(lista)
  assert.deepEqual(reservas.map(({ codigo }) => codigo), ["T10", "T9", "T11"])
  assert.deepEqual(reservas[1].entradas.map(({ pasaporte, tipo, nacimiento }) => [pasaporte, tipo, nacimiento]), [
    ["GB7081042", "adulto", "1988-12-03"], ["GB1111111", "niño", null],
  ])
  assert.equal(una("f1").ticket_count, 2)
  await marcarCompra(env, catalogos, { reserva: "f1", comprada: true }, YO, AHORA)
  assert.equal((await verEntradas(env, catalogos, AHORA)).reservas[1].compra.cantidad, 2)
})
