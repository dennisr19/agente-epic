import assert from "node:assert/strict"
import test from "node:test"
import { atenderHotel, crearEnlace } from "../src/hoteles.js"
import { agrupar, atenderGuia, atenderViaje, cambiarEquipo, verMapa, vigilarMapa } from "../src/mapa.js"
import { verEnvios } from "../src/operacion.js"
import { preparar } from "./base.js"

const A_LAS = (hora) => Date.parse(`2027-01-11T${hora}:00-06:00`)
const ORIGEN = "https://epic.test"

/** César y Vega llevan juntos el tour de la mañana en dos hoteles; Jorge lleva otro aparte. */
async function calle() {
  const { base, env } = preparar()
  base.exec(`INSERT INTO hotels (id, organization_id, name) VALUES ('h2','o','Los Altos');
    INSERT INTO drivers (id, organization_id, name) VALUES ('d2','o','Pendiente')`)
  const nueva = base.prepare("INSERT INTO reservations (id, organization_id, code, date, time, customer_name, people, tour_id, hotel_id, guide_id, driver_id, status) VALUES (?, 'o', ?, ?, ?, ?, 2, ?, ?, ?, ?, 'confirmed')")
  nueva.run("r1", "T1", "2027-01-11", "07:30", "Laura Smith", "t1", "h1", "g1", "d1")
  nueva.run("r2", "T2", "2027-01-11", "07:45", "Tom Baker", "t1", "h2", "g1", "d1")
  nueva.run("r3", "T3", "2027-01-11", "13:00", "Emma Stone", "t2", "h1", "g2", "d2")
  nueva.run("r4", "T4", "2027-01-12", "08:00", "Peter Klein", "t2", "h1", "g1", "d1")
  const mapa = (hora) => verMapa(env, true, A_LAS(hora))
  const { equipo } = await mapa("06:00")
  const codigo = (nombre) => equipo.find((uno) => uno.nombre === nombre).codigo
  const pedir = async (atender, ruta, hora, cuerpo, origin = ORIGEN) => {
    const respuesta = await atender(env, new Request(ORIGEN + ruta, cuerpo && { method: "POST", headers: { origin }, body: JSON.stringify(cuerpo) }), A_LAS(hora))
    return { ...(await respuesta.json()), http: respuesta.status }
  }
  return { base, env, equipo, codigo, mapa, guia: (nombre, ...resto) => pedir(atenderGuia, `/api/guia/${codigo(nombre)}`, ...resto), viaje: (cual, hora) => pedir(atenderViaje, `/api/viaje/${cual}`, hora) }
}
const AQUI = { lugar: { lat: 9.43, lng: -84.16, precision: 12.4 } }

test("cada guía y chofer recibe un solo enlace, sin los equipos ni Pendiente", async () => {
  const { equipo, mapa } = await calle()
  assert.deepEqual(equipo.map(({ nombre }) => nombre).sort(), ["Ana Mora", "César Solano", "Jorge Vega"])
  assert.deepEqual((await mapa("06:05")).equipo, equipo)
})

test("las recogidas del mismo tour y guía van juntas, y el equipo son dos personas", async () => {
  const { base, mapa } = await calle()
  const { grupos } = await mapa("06:00")
  assert.deepEqual(grupos.map(({ hora, reservas, personas }) => [hora, reservas.length, personas.map(({ nombre }) => nombre)]), [["07:30", 2, ["César Solano", "Ana Mora"]], ["13:00", 1, ["Jorge Vega"]]])
  base.exec("UPDATE reservations SET guide_id = 'g3' WHERE id = 'r1'")
  assert.deepEqual((await mapa("06:00")).grupos[0].personas.map(({ nombre }) => nombre), ["César Solano", "Jorge Vega", "Ana Mora"])
  // Sin guía no se sabe si van juntos: cada hora es su grupo.
  const fila = (time) => ({ date: "2027-01-11", time, tour_id: "t1", guia_id: null, equipo: [] })
  assert.equal(agrupar([fila("07:30"), fila("07:45"), fila("07:45"), fila("")]).length, 3)
})

test("un guía ve solo lo suyo, y lo de mañana solo si el dueño lo autorizó", async () => {
  const { base, guia } = await calle()
  const jorge = await guia("Jorge Vega", "06:00")
  assert.deepEqual([jorge.nombre, jorge.grupos.flatMap(({ reservas }) => reservas.map(({ cliente }) => cliente))], ["Jorge", ["Emma Stone"]])
  assert.deepEqual((await guia("César Solano", "06:00")).manana, [])
  base.exec("INSERT INTO agente_autorizaciones (fecha, usuario, autorizado_en) VALUES ('2027-01-12', 'x', 1)")
  assert.deepEqual((await guia("César Solano", "06:00")).manana[0].reservas.map(({ cliente }) => cliente), ["Peter Klein"])
  assert.deepEqual((await guia("Jorge Vega", "06:00")).manana, [])
})

test("la ubicación se guarda solo en horas de tour, se ve en el grupo y se borra al parar", async () => {
  const { base, guia, mapa, viaje } = await calle()
  const guardadas = () => base.prepare("SELECT count(*) AS n FROM agente_posiciones").get().n
  assert.equal((await guia("César Solano", "05:30", AQUI)).fuera, true)
  assert.equal((await guia("César Solano", "14:30", AQUI)).fuera, true)
  assert.equal(guardadas(), 0)
  assert.equal((await guia("César Solano", "07:10", AQUI)).guardada, A_LAS("07:10"))
  const { grupos } = await mapa("07:12")
  assert.deepEqual([grupos[0].estado, grupos[0].personas[0].lugar.fresca, grupos[1].personas[0].lugar], ["en_camino", true, null])
  const visto = await viaje(grupos[0].viaje, "07:12")
  assert.deepEqual([visto.estado, visto.quienes[0].nombre, visto.quienes[0].lugar.lat], ["en_camino", "César", 9.43])
  // Quien recibe el enlace de un grupo no ve huéspedes, hoteles ni teléfonos.
  assert.doesNotMatch(JSON.stringify(visto), /Laura|Baker|Falls|Altos|8888|Solano/)
  assert.equal((await viaje(grupos[0].viaje, "07:20")).quienes[0].lugar.fresca, false)
  await guia("César Solano", "07:21", { parar: true })
  assert.equal(guardadas(), 0)
  assert.ok((await guia("César Solano", "07:21", { lugar: { lat: "9", lng: 1 } })).aviso)
})

test("marca quién subió, avisa si no llegaron y se puede corregir", async () => {
  const { guia, mapa, viaje } = await calle()
  await guia("Ana Mora", "07:31", { reserva: "r1", estado: "subio" })
  const { grupos } = await guia("César Solano", "07:50", { reserva: "r2", estado: "no_llego" })
  assert.deepEqual(grupos[0].reservas.map(({ estado }) => estado), ["subio", "no_llego"])
  const visto = (await mapa("07:51")).grupos[0]
  assert.equal(visto.estado, "en_tour")
  assert.equal((await viaje(visto.viaje, "07:51")).recogidas, 2)
  await guia("César Solano", "07:52", { reserva: "r2", estado: null })
  assert.equal((await mapa("07:52")).grupos[0].reservas[1].estado, null)
  assert.match((await guia("Jorge Vega", "07:52", { reserva: "r1", estado: "subio" })).aviso, /ya no está/)
})

test("avisa una sola vez de una recogida tarde, y solo si el guía usa su enlace", async () => {
  const { base, env, guia, mapa } = await calle()
  const avisadas = () => base.prepare("SELECT clave FROM agente_tareas WHERE clave LIKE 'tarde:%'").all().map(({ clave }) => clave)
  await vigilarMapa(env, A_LAS("07:50"))
  assert.deepEqual([avisadas(), (await mapa("07:50")).grupos[0].estado], [[], "sin_noticias"])
  await guia("César Solano", "07:50", AQUI)
  await vigilarMapa(env, A_LAS("07:50"))
  assert.deepEqual([avisadas(), (await mapa("07:50")).grupos[0].estado], [["tarde:r1"], "tarde"])
  await vigilarMapa(env, A_LAS("08:00"))
  await vigilarMapa(env, A_LAS("08:05"))
  assert.deepEqual(avisadas(), ["tarde:r1", "tarde:r2"])
  await vigilarMapa(env, A_LAS("14:00"))
  assert.equal(base.prepare("SELECT count(*) AS n FROM agente_posiciones").get().n, 0)
})

test("un enlace cambiado, de alguien inactivo o usado desde otro sitio no abre nada", async () => {
  const { base, env, codigo, guia, viaje } = await calle()
  assert.equal((await guia("César Solano", "07:00", AQUI, "https://otro.test")).http, 403)
  await cambiarEquipo(env, { codigo: codigo("César Solano") }, A_LAS("07:00"))
  assert.equal((await guia("César Solano", "07:00")).http, 404)
  base.exec("UPDATE guides SET active = 0 WHERE id = 'g2'")
  assert.equal((await guia("Jorge Vega", "07:00")).http, 404)
  assert.equal((await viaje("nada", "07:00")).http, 404)
})

test("el enlace del guía va en el mensaje de su operación", async () => {
  const { env, codigo } = await calle()
  const { envios } = await verEnvios(env, "2027-01-11")
  assert.ok(envios.find(({ guia }) => guia === "César Solano").texto.includes(`${ORIGEN}/guia/${codigo("César Solano")}`))
})

test("el hotel ve el mapa solo en sus reservas de hoy", async () => {
  const { base, env, viaje } = await calle()
  await crearEnlace(env, { hotel: [{ id: "h1", active: 1 }], agente: [] }, { hotel: "h1" }, "x", 1)
  const { codigo } = base.prepare("SELECT codigo FROM agente_enlaces").get()
  const { reservas } = await (await atenderHotel(env, new Request(`${ORIGEN}/api/hotel/${codigo}`), A_LAS("07:00"))).json()
  assert.deepEqual(reservas.map(({ id, viaje: suyo }) => [id, Boolean(suyo)]), [["r4", false], ["r3", true], ["r1", true]])
  assert.equal((await viaje(reservas[2].viaje, "07:00")).tour, "Manuel Antonio")
})
