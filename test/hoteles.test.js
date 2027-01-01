import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { atenderHotel, avisarPedidos } from "../src/hoteles.js"
import { cargarCatalogos } from "../src/panel/catalogo.js"
import { administrarEnlace, responderPedido, verHoteles } from "../src/panel/control.js"
import { verReparto, guardarReparto } from "../src/panel/operacion.js"
import { historial, deshacer } from "../src/panel/cambios.js"
import { cierre } from "../src/panel/cuentas.js"
import { problemas } from "../src/manana.js"
import { leerReservas } from "../src/panel/reservas.js"
import { preparar } from "./base.js"

const AHORA = Date.parse("2027-01-10T15:00:00-06:00")
const DUENO = "dueno@epic.test"
let base, env, catalogos, enviados, falla
const reserva = (id, date, time, extra = {}) => {
  const fila = { id, organization_id: "o", code: `T${base.prepare("SELECT count(*) AS n FROM reservations").get().n + 1}`, date, time, customer_name: id, people: 2, tour_id: "t1", net_rate_cents: 6000, ...extra }
  const columnas = Object.keys(fila)
  base.prepare(`INSERT INTO reservations (${columnas}) VALUES (${columnas.map(() => "?")})`).run(...Object.values(fila))
}
const una = (id) => base.prepare("SELECT * FROM reservations WHERE id = ?").get(id)

beforeEach(async () => {
  ;({ base, env } = preparar())
  Object.assign(env, { CORREO_DUENO: DUENO, RESEND_API_KEY: "r", PANEL: "https://epic.test/asistente" })
  catalogos = await cargarCatalogos(env)
  enviados = []
  falla = false
  globalThis.fetch = async (url, { body }) => {
    assert.equal(url, "https://api.resend.com/emails")
    if (falla) return new Response("", { status: 500 })
    enviados.push(JSON.parse(body))
    return Response.json({})
  }
})

const enlace = async () => (await administrarEnlace(env, catalogos, { hotel: "h1", agente: "a2" }, DUENO, AHORA)).enlaces[0].codigo
const llamar = async (codigo, cuerpo, origen = "https://epic.test") => {
  const respuesta = await atenderHotel(env, new Request(`https://epic.test/api/hotel/${codigo}`, cuerpo && { method: "POST", headers: { origin: origen }, body: JSON.stringify(cuerpo) }), AHORA)
  return { estado: respuesta.status, ...(await respuesta.json()) }
}
const pedido = { tour: "t1", fecha: "2027-01-12", hora: "07:30", cliente: "Ana  Mora", personas: "3", habitacion: "12", recepcionista: "Luis", telefono: "", nota: "Tarjeta 4111 1111 1111 1111", envio: "11111111-1111-4111-8111-111111111111" }

test("el hotel reserva desde su enlace, entra en Epic y le avisa al dueño una vez", async () => {
  base.exec("UPDATE tours SET price_cents = 6000")
  for (const dia of ["03", "04", "05"]) reserva(`v${dia}`, `2027-01-${dia}`, "07:30", { hotel_id: "h1", net_rate_cents: 5500 })
  reserva("ajena", "2027-01-12", "07:30", { customer_name: "De otro hotel" })
  const codigo = await enlace()
  const inicio = await llamar(codigo)
  assert.deepEqual([inicio.hotel, inicio.tours[0].nombre, inicio.tours[0].horas], ["The Falls", "Manuel Antonio", []])
  const { reservas } = await llamar(codigo, pedido)
  assert.equal(reservas.length, 4)
  assert.deepEqual([reservas[0].estado, reservas[0].cliente, reservas[0].personas], ["enviada", "Ana Mora", 3])
  assert.ok(!JSON.stringify(reservas).match(/De otro hotel/))
  assert.equal(reservas[1].saldo, null)
  assert.equal(reservas[0].saldo, 165)
  const fila = una(`res_hotel_${pedido.envio}`)
  assert.deepEqual([fila.hotel_id, fila.agent_id, fila.net_rate_cents, fila.status, fila.code], ["h1", "a2", 5500, "confirmed", "T5"])
  assert.match(fila.note, /Enviada por Luis.*Habitación: 12.*tarjeta oculta/)
  await llamar(codigo, pedido)
  await avisarPedidos(env, AHORA)
  assert.equal(enviados.length, 1)
  assert.deepEqual([enviados[0].to, enviados[0].subject], [DUENO, "Nueva reserva de The Falls: Ana Mora, 3 pax"])
  assert.match((await llamar(codigo, { ...pedido, envio: "22222222-1111-4111-8111-111111111111" })).aviso, /ya tiene ese tour/)
})

test("guarda precio, depósito y pasaportes como los anota Epic", async () => {
  base.exec("UPDATE tours SET price_cents = 6000")
  const codigo = await enlace()
  const pasajeros = [
    { nombre: "Ana Mora", pasaporte: "abc100001", edad: "" }, { nombre: "Leo Mora", pasaporte: "20000002", edad: "11" },
    { nombre: "Sol Mora", pasaporte: "", edad: "13" }, { nombre: "", pasaporte: "", edad: "" },
  ]
  const { reservas } = await llamar(codigo, { ...pedido, personas: 4, precio: "60.00", deposito: "10", pasajeros })
  assert.deepEqual([reservas[0].saldo, reservas[0].pasaportes], [200, 2])
  const fila = una(`res_hotel_${pedido.envio}`)
  assert.deepEqual([fila.net_rate_cents, fila.deposit_cents, fila.ticket_count], [6000, 4000, 2])
  assert.match(fila.note, /Edades: Leo Mora 11, Sol Mora 13\. Falta el pasaporte de Sol Mora\./)
  assert.deepEqual(base.prepare("SELECT passport, name, kind FROM reservation_tickets ORDER BY name").all().map((una) => Object.values(una)), [["ABC100001", "Ana Mora", "adulto"], ["20000002", "Leo Mora", "niño"]])
  assert.match(enviados[0].html, /Saldo que se le paga a Epic:<\/b> \$200.*2 de 4/s)
  assert.doesNotMatch(enviados[0].html, /20000002/)
  const raro = await llamar(codigo, { ...pedido, cliente: "Otro", precio: "40", envio: "33333333-1111-4111-8111-111111111111" })
  assert.equal(raro.reservas.length, 2)
  assert.match(enviados[1].html, /precio es \$40 por persona y el habitual es \$60/)
  assert.match((await llamar(codigo, { ...pedido, cliente: "Más", deposito: "90", envio: "44444444-1111-4111-8111-111111111111" })).aviso, /depósito/)
})

test("el hotel ve cuando la reciben, o por qué no se puede", async () => {
  base.exec("UPDATE tours SET price_cents = 6000")
  const codigo = await enlace()
  await llamar(codigo, pedido)
  const id = `res_hotel_${pedido.envio}`
  await responderPedido(env, catalogos, { reserva: id }, DUENO, "Dueño", AHORA)
  assert.deepEqual((({ estado, por }) => [estado, por])((await llamar(codigo)).reservas[0]), ["recibida", "Dueño"])
  await assert.rejects(responderPedido(env, catalogos, { reserva: id, motivo: " " }, DUENO, "Dueño", AHORA), /motivo/)
  await responderPedido(env, catalogos, { reserva: id, motivo: "Ese día no hay guía" }, DUENO, "Dueño", AHORA)
  assert.deepEqual((({ estado, respuesta }) => [estado, respuesta])((await llamar(codigo)).reservas[0]), ["cancelada", "Ese día no hay guía"])
  assert.equal(una(id).status, "cancelled")
})

test("un enlace apagado, inventado o usado desde otro sitio no sirve", async () => {
  base.exec("UPDATE tours SET price_cents = 6000")
  const codigo = await enlace()
  assert.equal((await llamar("inventado")).estado, 404)
  assert.equal((await llamar(codigo, pedido, "https://malo.test")).estado, 403)
  await assert.rejects(administrarEnlace(env, catalogos, { codigo, activo: false }, "otra@epic.test", AHORA), /Solo el dueño/)
  await administrarEnlace(env, catalogos, { codigo, activo: false }, DUENO, AHORA)
  assert.equal((await llamar(codigo, pedido)).estado, 404)
  for (const mal of [{ tour: "t9" }, { fecha: "2027-02-30" }, { fecha: "2027-01-10", hora: "07:30" }, { personas: "0" }, { cliente: "" }, { recepcionista: "" }, { envio: "x" }]) {
    await administrarEnlace(env, catalogos, { codigo, activo: true }, DUENO, AHORA)
    assert.ok((await llamar(codigo, { ...pedido, ...mal })).aviso, JSON.stringify(mal))
  }
  assert.equal(base.prepare("SELECT count(*) AS n FROM reservations").get().n, 0)
})

test("si el correo falla, la reserva queda guardada y el aviso sale después", async () => {
  base.exec("UPDATE tours SET price_cents = 6000")
  falla = true
  const codigo = await enlace()
  assert.equal((await llamar(codigo, pedido)).reservas.length, 1)
  falla = false
  await avisarPedidos(env, AHORA)
  assert.equal(enviados.length, 1)
  assert.equal((await verHoteles(env, catalogos, "x")).pedidos[0].estado, "enviada")
})

test("reparte los guías según quién lleva cada tour, sin choques ni equipos en grupos chicos", async () => {
  for (let i = 1; i <= 4; i++) reserva(`v${i}`, `2027-01-0${i}`, "07:30", { guide_id: "g1" })
  for (let i = 1; i <= 2; i++) reserva(`w${i}`, `2027-01-0${i}`, "13:00", { guide_id: "g2" })
  reserva("x1", "2027-01-05", "07:30", { guide_id: "g3", people: 14 })
  reserva("p1", "2027-01-12", "07:30")
  reserva("p2", "2027-01-12", "08:30")
  reserva("p3", "2027-01-13", "07:30", { people: 14 })
  reserva("p4", "2027-01-14", "07:30", { guide_id: "g2" })
  reserva("p5", "2027-01-15", "07:30", { tour_id: "t3" })
  reserva("p6", "2027-01-16", "07:30", { tour_id: "t2" })
  const { dias } = await verReparto(env, catalogos, AHORA)
  const guias = Object.fromEntries(dias.flatMap(({ salidas }) => salidas.map(({ guia, reservas }) => [reservas[0].id, guia])))
  assert.deepEqual(guias, { p1: "g1", p2: "g2", p3: "g3", p5: "g1", p6: null })
  const { guardadas } = await guardarReparto(env, catalogos, { asignaciones: [{ id: "p1", guia: "g1", antes: null }, { id: "p3", guia: "g3", antes: null }] }, DUENO, AHORA)
  assert.deepEqual([guardadas, una("p1").guide_id, una("p3").guide_id, una("p2").guide_id], [2, "g1", "g3", null])
  await assert.rejects(guardarReparto(env, catalogos, { asignaciones: [{ id: "p1", guia: "g2", antes: null }] }, DUENO, AHORA), /mientras tanto/)
  const [cambio] = await historial(env)
  assert.equal(cambio.resumen, "Reparto de guías: 2 reservas")
  await deshacer(env, cambio, AHORA)
  assert.equal(una("p1").guide_id, null)
})

test("encuentra lo que está mal en las reservas próximas", async () => {
  base.exec("INSERT INTO tours (id, organization_id, name) VALUES ('t4','o','Bote Nocturno')")
  reserva("bien", "2027-02-01", "07:30")
  reserva("noche", "2027-02-01", "05:30", { tour_id: "t4" })
  reserva("gratis", "2027-02-02", "07:30", { net_rate_cents: 0 })
  reserva("c1", "2027-02-03", "07:30", { guide_id: "g1" })
  reserva("c2", "2027-02-03", "09:00", { guide_id: "g1", tour_id: "t2" })
  reserva("pronto", "2027-01-11", "07:30")
  reserva("lejos", "2027-12-05", "07:30")
  reserva("cancelada", "2027-02-02", null, { status: "cancelled" })
  const lista = problemas(await cargarCatalogos(env), await leerReservas(env), AHORA).map(({ clave }) => clave)
  assert.deepEqual(lista, ["pronto:guia", "noche:noche", "gratis:tarifa", "c1:choque", "c2:choque", "lejos:lejos"])
})

test("el cierre no inventa la ganancia si falta saber un pago", async () => {
  reserva("a", "2027-01-05", "07:30", { guide_id: "g1", agent_id: "a2" })
  reserva("b", "2027-01-05", "07:30", { guide_id: "g1" })
  const semana = { desde: "2027-01-04", hasta: "2027-01-10" }
  const dato = async (nombre) => (await cierre(env, catalogos, semana)).datos.find(([clave]) => clave === nombre)[1]
  assert.deepEqual([await dato("Facturado"), await dato("Ganancia")], ["$240", "Sin calcular"])
  base.exec("INSERT INTO agente_pagos VALUES ('1','o','guia',NULL,NULL,'salida',50,1), ('2','o','agente','a2',NULL,'porcentaje',10,1)")
  assert.deepEqual([await dato("Guías"), await dato("Comisiones"), await dato("Ganancia")], ["$50", "$12", "$178"])
})

const HORARIO = (extra) => base.prepare("INSERT INTO agente_ajustes (clave, valor, usuario, cambiado_en) VALUES ('horarios:h1', ?, 'x', 1)").run(JSON.stringify({ tours: { t1: { horas: ["07:30", "12:30"] } }, ...extra }))

test("un hotel con horario solo ofrece esas horas, y ningún otro hotel cambia", async () => {
  base.exec("UPDATE tours SET price_cents = 6000")
  const codigo = await enlace()
  const sin = (await llamar(codigo)).tours.find(({ id }) => id === "t1")
  assert.deepEqual([sin.horas, sin.fijo], [[], false])
  assert.match((await llamar(codigo, { ...pedido, hora: null })).aviso, /Escoge la fecha y la hora/)
  HORARIO()
  const tour = (await llamar(codigo)).tours.find(({ id }) => id === "t1")
  assert.deepEqual([tour.horas, tour.fijo, tour.consulta], [["07:30", "12:30"], true, false])
  assert.match((await llamar(codigo, { ...pedido, hora: "10:00", consulta: true })).aviso, /sale a las 07:30 y 12:30/)
  const { reservas } = await llamar(codigo, pedido)
  assert.deepEqual([reservas[0].estado, reservas[0].recepcionista, reservas[0].enviada, reservas[0].consulta], ["enviada", "Luis", AHORA, false])
  base.exec(`UPDATE agente_ajustes SET valor = '{"tours":{"t1":{"fuera":true}}}' WHERE clave = 'horarios:h1'`)
  assert.ok(!(await llamar(codigo)).tours.some(({ id }) => id === "t1"))
})

test("un tour que se cotiza entra sin precio aunque lo escriban", async () => {
  base.prepare("INSERT INTO agente_ajustes (clave, valor, usuario, cambiado_en) VALUES ('horarios:h1', ?, 'x', 1)").run(JSON.stringify({ tours: { t1: { horas: ["07:30"], cotiza: true } } }))
  await llamar(await enlace(), { ...pedido, precio: "50", deposito: "10" })
  assert.deepEqual([una(`res_hotel_${pedido.envio}`).net_rate_cents, una(`res_hotel_${pedido.envio}`).deposit_cents], [0, 0])
  assert.match(enviados[0].html, /Se cotiza: falta ponerle el precio para 3 personas/)
})

test("la hora consultada espera a Epic, que la acepta o propone otra", async () => {
  base.exec("UPDATE tours SET price_cents = 6000")
  HORARIO({ consulta: true })
  const codigo = await enlace(), id = `res_hotel_${pedido.envio}`
  assert.match((await llamar(codigo, { ...pedido, hora: "10:00" })).aviso, /sale a las/)
  const [primera] = (await llamar(codigo, { ...pedido, hora: "10:00", consulta: true })).reservas
  assert.deepEqual([primera.estado, primera.consulta, primera.propuesta], ["enviada", true, null])
  assert.match(una(id).note, /^Hora por confirmar/)
  assert.match((await llamar(codigo, { aceptar: id })).aviso, /ya no está abierta/)
  await assert.rejects(responderPedido(env, catalogos, { reserva: id, hora: "10:00" }, DUENO, "Dennis", AHORA), /misma hora/)
  await responderPedido(env, catalogos, { reserva: id, hora: "09:15" }, DUENO, "Dennis", AHORA)
  const [segunda] = (await llamar(codigo)).reservas
  assert.deepEqual([segunda.estado, segunda.hora, segunda.propuesta], ["enviada", "10:00", "09:15"])
  const [lista] = (await llamar(codigo, { aceptar: id })).reservas
  assert.deepEqual([lista.estado, lista.hora, lista.propuesta, lista.por], ["recibida", "09:15", null, "Dennis"])
  assert.doesNotMatch(una(id).note, /Hora por confirmar/)
  await llamar(codigo, { ...pedido, cliente: "Otro Huésped", hora: "11:00", consulta: true, envio: "33333333-1111-4111-8111-111111111111" })
  await responderPedido(env, catalogos, { reserva: "res_hotel_33333333-1111-4111-8111-111111111111" }, DUENO, "Dennis", AHORA)
  assert.deepEqual([una("res_hotel_33333333-1111-4111-8111-111111111111").time, /Hora por confirmar/.test(una("res_hotel_33333333-1111-4111-8111-111111111111").note)], ["11:00", false])
})
