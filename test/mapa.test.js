import assert from "node:assert/strict"
import test from "node:test"
import { atender } from "../src/panel/api.js"
import { agrupar, atenderEnlaceMapa, atenderGuia, cambiarEquipo, enlaceDelMapa, guardarSatelite, haySatelite, verMapa, vigilarMapa } from "../src/mapa.js"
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
  const mapa = (hora) => verMapa(env, A_LAS(hora))
  const { equipo } = await mapa("06:00")
  const codigo = (nombre) => equipo.find((uno) => uno.nombre === nombre).codigo
  const pedir = async (atender, ruta, hora, cuerpo, origin = ORIGEN) => {
    const respuesta = await atender(env, new Request(ORIGEN + ruta, cuerpo && { method: "POST", headers: { origin }, body: JSON.stringify(cuerpo) }), A_LAS(hora))
    return { ...(await respuesta.json()), http: respuesta.status }
  }
  return { base, env, equipo, codigo, mapa, guia: (nombre, ...resto) => pedir(atenderGuia, `/api/guia/${codigo(nombre)}`, ...resto) }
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
  const { base, guia, mapa } = await calle()
  const guardadas = () => base.prepare("SELECT count(*) AS n FROM agente_posiciones").get().n
  assert.equal((await guia("César Solano", "05:30", AQUI)).fuera, true)
  assert.equal((await guia("César Solano", "14:30", AQUI)).fuera, true)
  assert.equal(guardadas(), 0)
  assert.equal((await guia("César Solano", "07:10", AQUI)).guardada, A_LAS("07:10"))
  const { grupos } = await mapa("07:12")
  assert.deepEqual([grupos[0].estado, grupos[0].personas[0].lugar.fresca, grupos[1].personas[0].lugar], ["en_camino", true, null])
  assert.equal((await mapa("07:20")).grupos[0].personas[0].lugar.fresca, false)
  // La ubicación no sale por el enlace de nadie, ni siquiera el del chofer que va con el guía.
  assert.doesNotMatch(JSON.stringify([await guia("Ana Mora", "07:12"), await guia("César Solano", "07:12")]), /9\.43|84\.16/)
  await guia("César Solano", "07:21", { parar: true })
  assert.equal(guardadas(), 0)
  assert.ok((await guia("César Solano", "07:21", { lugar: { lat: "9", lng: 1 } })).aviso)
})

test("quien aceptó que se vea siempre sale en el mapa sin tour y a cualquier hora", async () => {
  const { base, env, codigo, guia, mapa } = await calle()
  const app = (nombre, puerta, hora) => atenderGuia(env, new Request(`${ORIGEN}/api/guia/${puerta}`, { method: "POST", body: new URLSearchParams({ id: codigo(nombre), lat: "9.38", lon: "-84.14", timestamp: String(A_LAS(hora) / 1000) }) }), A_LAS(hora))
  const de = async (nombre, hora) => (await mapa(hora)).equipo.find((uno) => uno.nombre === nombre)
  await app("Jorge Vega", "ubicacion", "03:00")
  assert.deepEqual([(await de("Jorge Vega", "03:01")).lugar, (await guia("Jorge Vega", "03:01")).siempre], [null, false])
  await app("Jorge Vega", "siempre", "03:02")
  const jorge = await de("Jorge Vega", "03:10")
  assert.deepEqual([jorge.lugar.lat, jorge.lugar.fresca, jorge.siempre, (await guia("Jorge Vega", "03:10")).siempre], [9.38, true, true, true])
  // El resto de la noche conserva su último punto, ya marcado como viejo. La limpieza no lo borra.
  await vigilarMapa(env, A_LAS("23:00"))
  assert.equal((await de("Jorge Vega", "23:00")).lugar.fresca, false)
  assert.equal((await mapa("03:10")).grupos.every(({ personas }) => personas.every(({ lugar }) => !lugar)), true)
  base.exec("DELETE FROM agente_posiciones")
})

test("quien es guía y chofer es una sola persona con cualquiera de sus enlaces", async () => {
  const { base, env, mapa, equipo } = await calle()
  base.exec(`INSERT INTO drivers (id, organization_id, name) VALUES ('d3','o','JORGE VEGA'), ('d4','o','Ellos Llegan Solos')`)
  assert.equal((await mapa("06:00")).equipo.length, equipo.length)
  const { codigo } = base.prepare("SELECT codigo FROM agente_equipo WHERE persona_id = 'd3'").get()
  await atenderGuia(env, new Request(`${ORIGEN}/api/guia/ubicacion`, { method: "POST", body: new URLSearchParams({ id: codigo, lat: "9.4", lon: "-84.1", timestamp: String(A_LAS("12:30") / 1000) }) }), A_LAS("12:30"))
  assert.equal((await mapa("12:31")).grupos[1].personas[0].lugar.lat, 9.4)
  await cambiarEquipo(env, { codigo }, A_LAS("12:32"))
  assert.equal(base.prepare("SELECT count(*) AS n FROM agente_equipo WHERE auto_en IS NOT NULL").get().n, 0)
})

test("con el permiso único la app manda la ubicación sola, y fuera de los tours se descarta", async () => {
  const { base, env, codigo, guia, mapa } = await calle()
  const app = async (hora, datos, dada = hora) => {
    const cuerpo = new URLSearchParams({ id: codigo("César Solano"), lat: "9.41", lon: "-84.15", timestamp: String(A_LAS(dada) / 1000), accuracy: "8.2", ...datos })
    return (await atenderGuia(env, new Request(`${ORIGEN}/api/guia/ubicacion`, { method: "POST", body: cuerpo }), A_LAS(hora))).status
  }
  const guardada = () => ({ ...base.prepare("SELECT lat, en, auto FROM agente_posiciones").get() })
  // De madrugada queda la hora de la señal, pero no el lugar.
  assert.equal(await app("03:00"), 200)
  assert.deepEqual([guardada(), (await guia("César Solano", "03:01")).auto], [{}, A_LAS("03:00")])
  await app("07:10")
  assert.deepEqual(guardada(), { lat: 9.41, en: A_LAS("07:10"), auto: 1 })
  // Quieto en un hotel sigue vigente 20 minutos. Lo que llega atrasado no pisa lo nuevo.
  await app("07:15", { lat: "9.99" }, "07:05")
  const { grupos, equipo } = await mapa("07:28")
  assert.deepEqual([grupos[0].personas[0].lugar.lat, grupos[0].personas[0].lugar.fresca], [9.41, true])
  assert.equal(equipo.find(({ nombre }) => nombre === "César Solano").auto, A_LAS("07:10"))
  // Un código viejo o datos malos reciben un sí, para que el teléfono no reintente sin parar.
  assert.deepEqual([await app("07:20", { id: "nada" }), await app("07:20", { lat: "x" }), await app("07:20", { lat: "", lon: "" })], [200, 200, 200])
  assert.equal(guardada().lat, 9.41)
  assert.equal((await atenderGuia(env, new Request(`${ORIGEN}/api/guia/ubicacion`), 1)).status, 404)
})

test("marca quién subió, avisa si no llegaron y se puede corregir", async () => {
  const { guia, mapa } = await calle()
  await guia("Ana Mora", "07:31", { reserva: "r1", estado: "subio" })
  const { grupos } = await guia("César Solano", "07:50", { reserva: "r2", estado: "no_llego" })
  assert.deepEqual(grupos[0].reservas.map(({ estado }) => estado), ["subio", "no_llego"])
  const visto = (await mapa("07:51")).grupos[0]
  assert.equal(visto.estado, "en_tour")
  await guia("César Solano", "07:52", { reserva: "r2", estado: null })
  assert.equal((await mapa("07:52")).grupos[0].reservas[1].estado, null)
  assert.match((await guia("Jorge Vega", "07:52", { reserva: "r1", estado: "subio" })).aviso, /ya no está/)
})

test("avisa una sola vez de una recogida tarde, y solo si el guía usa su enlace", async () => {
  const { base, env, guia, mapa } = await calle()
  const avisadas = () => base.prepare("SELECT clave FROM agente_tareas WHERE clave LIKE 'tarde:%'").all().map(({ clave }) => clave)
  await vigilarMapa(env, A_LAS("07:50"))
  assert.deepEqual([avisadas(), (await mapa("07:50")).grupos[0].estado], [[], "sin_noticias"])
  // Con la ubicación sola no se sabe si ya subieron: no se avisa de un atraso que tal vez no existe.
  await guia("César Solano", "07:40", AQUI)
  await vigilarMapa(env, A_LAS("07:41"))
  assert.deepEqual([avisadas(), (await mapa("07:41")).grupos[0].estado], [[], "en_camino"])
  await guia("Ana Mora", "07:45", { reserva: "r2", estado: "subio" })
  await guia("Ana Mora", "07:46", { reserva: "r2", estado: null })
  await vigilarMapa(env, A_LAS("07:50"))
  assert.deepEqual([avisadas(), (await mapa("07:50")).grupos[0].estado], [["tarde:r1"], "tarde"])
  await vigilarMapa(env, A_LAS("08:00"))
  await vigilarMapa(env, A_LAS("08:05"))
  assert.deepEqual(avisadas(), ["tarde:r1", "tarde:r2"])
  await vigilarMapa(env, A_LAS("14:00"))
  assert.equal(base.prepare("SELECT count(*) AS n FROM agente_posiciones").get().n, 0)
})

test("un enlace cambiado, de alguien inactivo o usado desde otro sitio no abre nada", async () => {
  const { base, env, codigo, guia } = await calle()
  assert.equal((await guia("César Solano", "07:00", AQUI, "https://otro.test")).http, 403)
  await cambiarEquipo(env, { codigo: codigo("César Solano") }, A_LAS("07:00"))
  assert.equal((await guia("César Solano", "07:00")).http, 404)
  base.exec("UPDATE guides SET active = 0 WHERE id = 'g2'")
  assert.equal((await guia("Jorge Vega", "07:00")).http, 404)
})

test("el enlace del guía va en el mensaje de su operación", async () => {
  const { env, codigo } = await calle()
  const { envios } = await verEnvios(env, "2027-01-11")
  assert.ok(envios.find(({ guia }) => guia === "César Solano").texto.includes(`${ORIGEN}/guia/${codigo("César Solano")}`))
})

test("el mapa lo abre solo quien tiene usuario en Epic", async () => {
  const { env } = await calle()
  env.CORREO_DUENO = "Dueno@epic.test"
  const abrir = async (user) => {
    const respuesta = await atender({ fetch: async () => Response.json(user && { user }) }, env, new Request(`${ORIGEN}/api/agente/mapa`), {}, {})
    return { ...(await respuesta.json()), http: respuesta.status }
  }
  const propio = await abrir({ email: "empleado@epic.test", organizationId: "o" })
  assert.deepEqual([propio.equipo.length, propio.dueno], [3, false])
  assert.deepEqual(await abrir(null), { error: "Vuelve a iniciar sesión en Epic.", http: 401 })
  assert.equal((await abrir({ email: "otro@otra.test", organizationId: "x" })).http, 401)
})

test("el enlace del dueño abre el mapa sin clientes ni teléfonos, y al cambiarlo el anterior se apaga", async () => {
  const { base, env, guia } = await calle()
  base.exec("UPDATE tours SET name = 'Kayak al Manglar' WHERE id = 't1'; UPDATE tours SET name = 'Sea Kayaking Tour' WHERE id = 't2'")
  const enlace = await enlaceDelMapa(env, "dueno", 1)
  assert.equal(await enlaceDelMapa(env, "dueno", 2), enlace)
  const pedir = async (codigo, hora, cuerpo, origin = ORIGEN) => {
    const respuesta = await atenderEnlaceMapa(env, new Request(`${ORIGEN}/api/mapa/${codigo}`, cuerpo && { method: "POST", headers: { origin }, body: JSON.stringify(cuerpo) }), A_LAS(hora))
    return { http: respuesta.status, ...(await respuesta.json()) }
  }
  const temprano = await pedir(enlace, "06:00")
  assert.deepEqual(temprano.proximo, { fecha: "2027-01-11", hora: "07:30", tour: "Kayak al Manglar" })
  assert.deepEqual(temprano.personas.map(({ nombre, lugar }) => [nombre, lugar]), [["Ana Mora", null], ["César Solano", null]])
  await guia("César Solano", "07:20", AQUI)
  const visto = await pedir(enlace, "07:21")
  assert.equal(visto.personas.find(({ nombre }) => nombre === "César Solano").lugar.lat, 9.43)
  assert.ok(!/Laura|Tom|telefono|enlace/.test(JSON.stringify(visto)))
  assert.equal((await pedir(enlace, "14:00")).proximo, null)
  // Mover la salida: solo desde la propia página y cerca de El Cocal.
  assert.equal((await pedir(enlace, "07:22", { salida: { lat: 9.4371, lng: -84.1684 } }, "https://otra.test")).http, 403)
  assert.equal((await pedir(enlace, "07:22", { salida: { lat: 9.9, lng: -84.1684 } })).http, 400)
  assert.deepEqual((await pedir(enlace, "07:22", { salida: { lat: 9.4371, lng: -84.1684, x: 1 } })).salida, { lat: 9.4371, lng: -84.1684 })
  assert.equal((await pedir("otro", "07:22")).http, 404)
  const nuevo = await enlaceDelMapa(env, "dueno", 3, true)
  assert.deepEqual([(await pedir(enlace, "07:23")).http, (await pedir(nuevo, "07:23")).http], [404, 200])
})

test("la foto satelital solo se enciende con un código que Mapbox acepta", async () => {
  const { env } = await calle()
  const codigo = await enlaceDelMapa(env, "dueno", 1)
  const visto = async () => (await (await atenderEnlaceMapa(env, new Request(`${ORIGEN}/api/mapa/${codigo}`), A_LAS("06:00"))).json()).satelite
  const mapbox = (estado) => async (url) => { assert.match(url, /^https:\/\/api\.mapbox\.com\//); return new Response("", { status: estado }) }
  assert.equal(await visto(), null)
  await assert.rejects(guardarSatelite(env, "dueno", 2, "sk.uno.dos", mapbox(200)), /secreto/)
  await assert.rejects(guardarSatelite(env, "dueno", 2, "pk.uno", mapbox(200)), /completo/)
  await assert.rejects(guardarSatelite(env, "dueno", 2, "pk.uno.dos", mapbox(401)), /no aceptó/)
  assert.equal(await haySatelite(env), false)
  assert.deepEqual(await guardarSatelite(env, "dueno", 3, "pk.uno.dos", mapbox(200)), { satelite: true })
  assert.equal(await visto(), "pk.uno.dos")
  await guardarSatelite(env, "dueno", 4, "")
  assert.equal(await visto(), null)
})
