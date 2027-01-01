import assert from "node:assert/strict"
import { conCalendario } from "../src/panel/plan.js"
import { beforeEach, test } from "node:test"
import { atender, ejecutar } from "../src/panel/api.js"
import { aprobar, deshacer, historial } from "../src/panel/cambios.js"
import { cargarCatalogos } from "../src/panel/catalogo.js"
import { completarPagos } from "../src/panel/cuentas.js"
import { eliminarReserva, recuperarReserva, vaciarEliminadas, verEliminar } from "../src/panel/eliminar.js"
import { agendar, cambiarAgregada, responderCupo, verAuditoria, verSinAgendar } from "../src/panel/historial.js"
import { guardarEntradas, leerPasaporte, marcarCompra, verEntradas } from "../src/panel/entradas.js"
import { cambiarPrecio, verPrecios } from "../src/panel/precios.js"
import { autorizarOperacion, guardarOperacion, verOperacion } from "../src/panel/operacion.js"
import { normalizarHora } from "../src/panel/valores.js"
import { preparar } from "./base.js"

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
  ;({ base, env } = preparar())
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
    ["Fecha", "13/01/2027"], ["Hora", "14:00"], ["Personas", "4"], ["Guía", "Jorge Vega"], ["Nota", "Vegetariano"],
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

test("un cambio con una sola fecha no toca los días siguientes", async () => {
  await assert.rejects(cambiar("cambiar_reservas", { filtro: { desde: "2027-01-11" }, campos: campos({ chofer: "ana" }) }), /No encontré/)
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
  const { propuesta } = await cambiar("regla_pago", { catalogo: "guia", nombre: "cesar solano", campos: campos({ modo: "salida", valor: 50 }) })
  await aprobar(env, { id: propuesta.id }, YO, AHORA)
  const despues = await pedir({ intencion: "deuda", nombre: "cesar", catalogo: "guia" })
  // Dos reservas de la misma salida se pagan una vez. La del equipo no se suma sin saber cómo se reparte.
  assert.match(despues.bloques[0].texto, /A César Solano se le deben \$50 como guía/)
  assert.match(despues.bloques[1].texto, /Cesar & Vega tiene sin pagar/)
  const pago = await cambiar("marcar_pago", { catalogo: "guia", nombre: "cesar solano", filtro: {}, campos: campos({ pagado: "si" }) })
  await aprobar(env, { id: pago.propuesta.id }, YO, AHORA)
  assert.equal(una("v1").guide_paid_at, AHORA)
  const queda = await pedir({ intencion: "deuda", nombre: "cesar solano" })
  assert.deepEqual(queda.bloques.map(({ texto }) => texto.split(" tiene")[0]), ["Cesar & Vega"])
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
  assert.deepEqual(guias.map(({ nombre }) => nombre), ["César Solano", "Cesar & Vega", "Jorge Vega"].sort())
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

test("escribe la operación en el chat y responde preguntas abiertas con los datos de Epic", async () => {
  const pedidos = []
  let plan = "esto no es un plan"
  const viejo = env.AI
  env.AI = { run: async (_modelo, { messages, response_format }) => (pedidos.push(messages), { response: response_format ? plan : "**Falta** un guía." }) }
  const epic = { fetch: async () => Response.json({ user: { email: YO, organizationId: "o" } }) }
  const decir = async (texto) => (await atender(epic, env, new Request("https://epic.test/api/agente/chat", {
    method: "POST", headers: { "Content-Type": "application/json", origin: "https://epic.test" }, body: JSON.stringify({ mensajes: [{ rol: "usuario", texto }] }),
  }), {}, {})).json()
  // Aunque el plan no se entienda, contesta.
  assert.deepEqual(await decir("¿qué ves?"), { texto: "Falta un guía.", escrito: true })
  plan = '{"intencion":"consultar","desde":"2027-01-12"}'
  await decir("dame ideas para ese día")
  const datos = pedidos.at(-1)[0].content
  assert.match(datos, /2027-01-12 a 2027-01-12/)
  assert.match(datos, /2027-01-12 \| .*Manuel Antonio/)
  assert.doesNotMatch(datos, /88887777/)
  plan = '{"intencion":"operacion","desde":"2027-01-12"}'
  const { texto, operacion } = await decir("escríbeme la operación")
  assert.match(texto, /^Operación del 12\/01\/2027\n[\s\S]*Manuel Antonio/)
  assert.equal(operacion, "2027-01-12")
  env.AI = viejo
})

test("el calendario del chat es el de Costa Rica aunque en el servidor ya sea otro día", () => {
  const [antes, ultimo] = conCalendario([{ role: "user", content: "hola" }, { role: "user", content: "operación de mañana" }], Date.parse("2027-01-11T18:20:00-06:00"))
  assert.equal(antes.content, "hola")
  assert.match(ultimo.content, /^operación de mañana\n/)
  assert.match(ultimo.content, /Hoy: lunes 2027-01-11\. Mañana: martes 2027-01-12\. Pasado mañana: miércoles 2027-01-13\. Ayer: domingo 2027-01-10\. Próximos: jueves 2027-01-14, viernes 2027-01-15/)
})

test("si varias reservas tienen el mismo nombre, hay que marcar cuál", async () => {
  reserva("f4", "T12", "2027-01-20", "07:30", "Juan Pérez", 2)
  const { propuesta } = await cambiar("cambiar_reservas", { filtro: { cliente: "juan" }, campos: campos({ estado: "cancelled" }) })
  assert.deepEqual(propuesta.operaciones.map(({ elegir }) => elegir), [true, true])
  await assert.rejects(aprobar(env, { id: propuesta.id, incluidos: [] }, YO, AHORA), /No elegiste/)
})

test("un nombre suelto es la persona y no sus equipos", async () => {
  const { propuesta } = await cambiar("regla_pago", { catalogo: "guia", nombre: "Cesar", campos: campos({ modo: "salida", valor: 50 }) })
  assert.equal(propuesta.operaciones[0].titulo, "Pago a César Solano")
  const equipo = await cambiar("regla_pago", { catalogo: "guia", nombre: "Cesar & Vega", campos: campos({ modo: "salida", valor: 80 }) })
  assert.equal(equipo.propuesta.operaciones[0].titulo, "Pago a Cesar & Vega")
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
  assert.deepEqual(envios.map(({ guia, estado }) => [guia, estado]), [["César Solano", "manual"]])
  assert.match(envios[0].texto, /7:30 a\. m\., Manuel Antonio, Juan Pérez, 2 pax\n/)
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

test("prepara el resumen de un día para el WhatsApp de quien lo pide", async () => {
  const pregunta = async (texto, intencion, usuario = YO, desde = "2027-01-12") => {
    const mensajes = [{ rol: "usuario", texto }]
    env.AI = { run: async () => ({ response: { intencion, desde } }) }
    const epic = { fetch: async () => Response.json({ user: { email: usuario, name: "Jorge Dueño", organizationId: env.ORGANIZACION_ID } }) }
    const peticion = new Request("https://epic.test/api/agente/chat", {
      method: "POST", headers: { origin: "https://epic.test", "Content-Type": "application/json" }, body: JSON.stringify({ mensajes }),
    })
    return (await atender(epic, env, peticion, {}, {})).json()
  }
  env.CORREO_DUENO = YO
  base.exec("UPDATE guides SET phone = '8888 1234' WHERE id = 'g2'")
  const { whatsapp } = await pregunta("quiero enviarme un resumen al whatssap de la operación del martes", "operacion")
  assert.equal(whatsapp.telefono, "50688881234")
  assert.match(whatsapp.texto, /^\*Operación del 12\/01\/2027\*\n3 reservas, 7 pax\n\n\*7:30 a\. m\., Manuel/)
  assert.match(whatsapp.texto, /Juan Pérez, 2 pax, .*SIN GUÍA|Juan Pérez, 2 pax, SIN GUÍA/)
  assert.equal((await pregunta("mándame la operación al whatsapp", "whatsapp", "otra@epic.test")).whatsapp.telefono, null)
  assert.equal((await pregunta("manda la operación a los guías por whatsapp", "whatsapp")).operacion, "2027-01-12")
  assert.match((await pregunta("mándame la operación al wasap", "whatsapp", YO, "2027-01-20")).texto, /No hay salidas confirmadas el 20\/01\/2027/)
})

test("lo que se pide de otra forma o para otra persona lo escribe el modelo", async () => {
  const pedir = async (textos, intencion) => {
    let vuelta = 0
    env.AI = { run: async () => ({ response: vuelta++ ? "Texto escrito" : { intencion, desde: "2027-01-12" } }) }
    const mensajes = textos.map((texto, puesto) => ({ rol: puesto % 2 ? "agente" : "yo", texto }))
    const epic = { fetch: async () => Response.json({ user: { email: YO, name: "Jorge Dueño", organizationId: env.ORGANIZACION_ID } }) }
    const peticion = new Request("https://epic.test/api/agente/chat", { method: "POST", headers: { origin: "https://epic.test", "Content-Type": "application/json" }, body: JSON.stringify({ mensajes }) })
    return (await (await atender(epic, env, peticion, {}, {})).json()).texto
  }
  assert.equal(await pedir(["operación del martes en inglés"], "operacion"), "Texto escrito")
  assert.equal(await pedir(["la operación", "Operación del 12/01/2027", "ahora solo los de Ana"], "operacion"), "Texto escrito")
  assert.equal(await pedir(["escríbele un mensaje a Jorge con lo que tiene"], "whatsapp"), "Texto escrito")
  assert.match(await pedir(["escríbeme la operación"], "operacion"), /^Operación del 12\/01\/2027/)
})

test("una reserva eliminada sale de Epic, se recupera completa y a los 30 días se borra", async () => {
  const antes = una("f1")
  base.exec("INSERT INTO reservation_tickets VALUES ('p1', 'f1', 'X1', 'Uno', 'adulto'), ('p2', 'f2', 'X2', 'Dos', 'adulto'); INSERT INTO reservation_meals VALUES ('m1', 'f1', 'op', 2)")
  const cuantos = (tabla, donde = "1") => base.prepare(`SELECT count(*) AS n FROM ${tabla} WHERE ${donde}`).get().n
  const total = cuantos("reservations")
  await eliminarReserva(env, { reserva: "f1" }, YO, AHORA)
  assert.equal(una("f1"), undefined)
  assert.deepEqual([cuantos("reservations"), cuantos("reservation_tickets"), cuantos("reservation_meals")], [total - 1, 1, 0])
  await assert.rejects(eliminarReserva(env, { reserva: "f1" }, YO, AHORA), /ya no está/)
  const { eliminadas, reservas } = await verEliminar(env, catalogos, AHORA)
  assert.deepEqual([eliminadas[0].codigo, eliminadas[0].usuario, eliminadas[0].hasta], [antes.code, YO, "2027-02-09"])
  assert.ok(reservas.every(({ id }) => id !== "f1"))

  await recuperarReserva(env, { reserva: "f1" }, AHORA + 5)
  assert.deepEqual({ ...una("f1") }, { ...antes, updated_at: AHORA + 5 })
  assert.deepEqual([cuantos("reservation_tickets"), cuantos("reservation_meals"), cuantos("agente_eliminadas")], [2, 1, 0])

  await eliminarReserva(env, { reserva: "f1" }, YO, AHORA)
  reserva("nueva", antes.code, "2027-01-20", "07:30", "Otra", 2)
  assert.match((await recuperarReserva(env, { reserva: "f1" }, AHORA)).texto, /Recuperada con el código T\d+, porque/)
  assert.equal(una("nueva").code, antes.code)

  await eliminarReserva(env, { reserva: "f1" }, YO, AHORA)
  base.exec("INSERT INTO agente_entradas (reserva_id, pasaporte) VALUES ('f1', 'X1'), ('f2', 'X2')")
  await vaciarEliminadas(env, AHORA + 29 * 86_400_000)
  assert.equal(cuantos("agente_eliminadas"), 1)
  await vaciarEliminadas(env, AHORA + 31 * 86_400_000)
  assert.deepEqual([cuantos("agente_eliminadas"), cuantos("agente_entradas")], [0, 1])
  await assert.rejects(recuperarReserva(env, { reserva: "f1" }, AHORA), /ya no se puede recuperar/)
})

test("si alguien cambia la reserva mientras se elimina, no se borra nada", async () => {
  const lote = env.DB.batch
  env.DB.batch = (pasos) => { base.exec("UPDATE reservations SET people = 9, updated_at = 77 WHERE id = 'f1'"); return lote.call(env.DB, pasos) }
  await assert.rejects(eliminarReserva(env, { reserva: "f1" }, YO, AHORA), /Alguien cambió/)
  assert.equal(una("f1").people, 9)
  assert.equal(base.prepare("SELECT count(*) AS n FROM agente_eliminadas").get().n, 0)
})

test("en el chat, eliminar solo enseña las reservas y pide confirmar", async () => {
  const pedir = (filtro) => ejecutar(env, catalogos, { intencion: "eliminar", filtro }, YO, AHORA, "Yo", [])
  assert.deepEqual((await pedir({ codigos: ["9"] })).eliminar, ["f1"])
  assert.equal((await pedir({ cliente: "", codigos: [] })).irAEliminar, true)
  assert.ok(una("f1"))
})

test("la lista de precios: el dueño cambia uno, se ve el de antes, la página avisa si dice otro y las reservas no cambian", async () => {
  const red = globalThis.fetch
  globalThis.fetch = async () => Response.json({ tours: [{ slug: "manuel-antonio-national-park-guided-tour", title: "Tour", price: { amount: "$60" } }] })
  try {
    env.CORREO_DUENO = YO
    base.exec("UPDATE tours SET price_cents = 6000 WHERE id = 't1'")
    const reservas = JSON.stringify(base.prepare("SELECT * FROM reservations").all())
    const ver = async () => (await verPrecios(env, YO)).precios.find(({ id }) => id === "t1")
    assert.deepEqual([(await ver()).antes, (await ver()).web.cents], [null, 6000])
    await cambiarPrecio(env, { tour: "t1", precio: "65,50", visto: 6000 }, YO, AHORA)
    const { precio, antes, web } = await ver()
    assert.deepEqual([precio, antes, web.cents], [6550, 6000, 6000])
    assert.match(web.es, /^https:\/\/epicadventurescr\.com\/es\/tours\//)
    await assert.rejects(cambiarPrecio(env, { tour: "t1", precio: "70", visto: 6000 }, YO, AHORA), /hace un momento/)
    for (const precio of ["", "0", "-5", "gratis", "1e9"]) await assert.rejects(cambiarPrecio(env, { tour: "t1", precio, visto: 6550 }, YO, AHORA), /Escribe el precio/)
    await assert.rejects(cambiarPrecio(env, { tour: "t1", precio: "70", visto: 6550 }, "otra@epic.test", AHORA), /Solo el dueño/)
    await cambiarPrecio(env, { tour: "t1", precio: 60, visto: 6550 }, YO, AHORA + 1)
    assert.equal((await ver()).precio, 6000)
    assert.equal(JSON.stringify(base.prepare("SELECT * FROM reservations").all()), reservas)
    globalThis.fetch = async () => { throw new Error("sin red") }
    assert.equal((await ver()).web.cents, undefined)
  } finally {
    globalThis.fetch = red
    delete env.CORREO_DUENO
  }
})

const solicitud = (id, datos, extra = {}) => {
  const fila = { id, remitente: "web@epic.test", asunto: "New reservation request", cuerpo: "x", recibido_en: AHORA - 1000, estado: "revisar", motivo: "Falta: hora.", datos: JSON.stringify({ tipo: "reserva", cliente: "Jane Doe", correo: "jane@example.com", tours: ["Manuel Antonio"], fecha: "2027-01-20", hora: null, personas: 2, ...datos }), ...extra }
  const columnas = Object.keys(fila)
  base.prepare(`INSERT INTO agente_correos (${columnas}) VALUES (${columnas.map(() => "?")})`).run(...Object.values(fila))
}

test("lo que falta se agenda con un toque y sin duplicar; la auditoría dice de dónde vino, y el parque espera al dueño", async () => {
  env.CORREO_DUENO = YO
  solicitud("p1", {})
  solicitud("p2", { tours: ["Kayak al Manglar"], fecha: "2027-01-21" })
  solicitud("p3", { cliente: "Juan Perez", correo: "juan@example.com", fecha: "2027-01-12" })
  solicitud("p4", { cliente: "Pasada", correo: "v@example.com", fecha: "2027-01-02" })
  const { clientes } = await verSinAgendar(env, catalogos, AHORA)
  const de = (nombre) => clientes.find(({ cliente }) => cliente === nombre)
  assert.deepEqual(de("Jane Doe").pedidos.map(({ nombre, motivo }) => [nombre, motivo]), [["Manuel Antonio", "Falta la hora."], ["Kayak al Manglar", "Falta la hora."]])
  assert.deepEqual([de("Juan Perez").pedidos[0].motivo, de("Juan Perez").abierta], ["Ya existe la reserva T9 de Juan Pérez.", false])
  assert.deepEqual([de("Pasada").pedidos[0].motivo, de("Pasada").abierta], ["La fecha ya pasó.", false])

  const pedidos = [{ tour: "t1", fecha: "2027-01-20", hora: "07:40", personas: "2" }, { tour: "t2", fecha: "2027-01-21", hora: "08:30", personas: "2" }]
  const poner = (id, unos) => agendar(env, catalogos, { id, pedidos: unos }, YO, "Dennis", AHORA)
  await assert.rejects(poner("p1", [{ ...pedidos[0], hora: "" }]), /fecha y la hora/)
  await assert.rejects(poner("p1", [{ ...pedidos[0], fecha: "2027-01-19" }]), /cierra los martes/)
  await assert.rejects(poner("p1", [pedidos[0], pedidos[0]]), /dos veces/)
  await assert.rejects(poner("p3", [{ ...pedidos[0], fecha: "2027-01-12" }]), /Ya existe la reserva T9/)
  await poner("p1", pedidos)
  await assert.rejects(poner("p1", pedidos), /ya se atendió/)
  base.exec("INSERT INTO agente_enlaces (codigo, hotel_id, usuario, creado_en) VALUES ('x', 'h1', 'yo', 1)")
  base.exec(`INSERT INTO agente_pedidos (reserva_id, codigo, recepcionista, enviado_en) VALUES ('f2', 'x', 'Rita', ${AHORA + 1})`)
  const lineas = async () => (await verAuditoria(env, catalogos, YO)).lineas
  assert.deepEqual((await lineas()).map(({ personas, tour, origen, entradas, aprobar }) => [personas, tour, origen, entradas, aprobar]), [
    [3, "Manuel Antonio", "The Falls", false, true], [2, "Manuel Antonio", "Página (Gmail)", true, false], [2, "Kayak al Manglar", "Página (Gmail)", false, false],
  ])
  const [, { id }, otra] = await lineas()
  assert.match(una(id).note, /^Falta confirmar entradas del parque\./)
  await assert.rejects(responderCupo(env, { reserva: id, hay: true }, "otra@epic.test", "Otra", AHORA), /Solo el dueño/)
  await responderCupo(env, { reserva: id, hay: true }, YO, "Dennis", AHORA)
  await assert.rejects(responderCupo(env, { reserva: id, hay: false }, YO, "Dennis", AHORA), /Ya se había respondido/)
  assert.match(una(id).note, /^Dennis confirmó que hay entradas/)
  const estado = async () => [una(otra.id).status, (await lineas()).find((linea) => linea.id === otra.id).estado]
  await cambiarAgregada(env, { reserva: otra.id }, YO, AHORA)
  assert.deepEqual(await estado(), ["cancelled", "deshecha"])
  await cambiarAgregada(env, { reserva: otra.id, volver: true }, YO, AHORA)
  assert.deepEqual(await estado(), ["confirmed", "agregada"])
  await assert.rejects(cambiarAgregada(env, { reserva: "f1" }, YO, AHORA), /No encontré/)
  await eliminarReserva(env, { reserva: otra.id }, YO, AHORA)
  assert.equal((await lineas()).find((linea) => linea.id === otra.id).estado, "eliminada")
})
