import assert from "node:assert/strict"
import { createECDH, createDecipheriv, hkdfSync, verify, createPublicKey } from "node:crypto"
import { beforeEach, test } from "node:test"
import { archivoDeLaApp } from "../src/aplicacion.js"
import { avisarAlHotel, empujar, guardarAparato, llavePublica } from "../src/empuje.js"
import { atenderHotel } from "../src/hoteles.js"
import { avisarClientes } from "../src/espera.js"
import { insistir } from "../src/insistir.js"
import { avisarSolicitudes } from "../src/solicitudes.js"
import { deshacer, historial } from "../src/panel/cambios.js"
import { cargarCatalogos } from "../src/panel/catalogo.js"
import { administrarEnlace, atenderCliente, esperanRespuesta, responderPedido, resolverSolicitud, verControl, verHoteles } from "../src/panel/control.js"
import { escuchar } from "../src/panel/voz.js"
import { preparar } from "./base.js"

const AHORA = Date.parse("2027-01-10T15:00:00-06:00")
const DUENO = "dueno@epic.test"
let base, env, catalogos, correos, empujes, respuestaPush, codigo

/** Un teléfono de mentira que descifra como lo haría el navegador. */
function telefono(endpoint) {
  const ecdh = createECDH("prime256v1")
  ecdh.generateKeys()
  const auth = Buffer.alloc(16, 7)
  return {
    suscripcion: { endpoint, keys: { p256dh: ecdh.getPublicKey("base64url"), auth: auth.toString("base64url") } },
    abrir(cuerpo) {
      const [sal, suya, cifrado] = [cuerpo.subarray(0, 16), cuerpo.subarray(21, 86), cuerpo.subarray(86)]
      const base = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(suya), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), suya]), 32))
      const llave = Buffer.from(hkdfSync("sha256", base, sal, "Content-Encoding: aes128gcm\0", 16))
      const claro = createDecipheriv("aes-128-gcm", llave, Buffer.from(hkdfSync("sha256", base, sal, "Content-Encoding: nonce\0", 12)))
      claro.setAuthTag(cifrado.subarray(-16))
      const texto = Buffer.concat([claro.update(cifrado.subarray(0, -16)), claro.final()])
      assert.equal(texto.at(-1), 2)
      return JSON.parse(texto.subarray(0, -1))
    },
  }
}
const una = (id) => base.prepare("SELECT * FROM reservations WHERE id = ?").get(id)

beforeEach(async () => {
  ;({ base, env } = preparar())
  Object.assign(env, { CORREO_DUENO: DUENO, RESEND_API_KEY: "r", PANEL: "https://epic.test/asistente" })
  base.exec(`INSERT INTO "user" (id, name, email, organization_id) VALUES ('u1', 'Dennis', '${DUENO}', 'o')`)
  const nueva = base.prepare("INSERT INTO reservations (id, organization_id, code, date, time, customer_name, people, tour_id, hotel_id, guide_id, net_rate_cents, deposit_cents, status) VALUES (?, 'o', ?, ?, ?, ?, ?, 't1', ?, ?, 6000, ?, ?)")
  nueva.run("r1", "T1", "2027-01-14", "07:30", "Ana Mora", 2, "h1", "g1", 2000, "confirmed")
  nueva.run("r2", "T2", "2027-01-15", "09:00", "Leo Vega", 2, null, "g1", 0, "confirmed")
  nueva.run("r3", "T3", "2027-01-16", "08:00", "Sol Ruiz", 2, "h1", null, 0, "cancelled")
  catalogos = await cargarCatalogos(env)
  ;[correos, empujes, respuestaPush] = [[], [], 201]
  globalThis.fetch = async (url, { body, headers }) => {
    if (url === "https://api.resend.com/emails") {
      correos.push(JSON.parse(body))
      return Response.json({})
    }
    empujes.push({ url, headers, cuerpo: Buffer.from(body) })
    return new Response(null, { status: respuestaPush })
  }
  codigo = (await administrarEnlace(env, catalogos, { hotel: "h1" }, DUENO, AHORA)).enlaces[0].codigo
})
const pedir = async (solicitud, recepcionista = "Luis") =>
  (await atenderHotel(env, new Request(`https://epic.test/api/hotel/${codigo}`, { method: "POST", headers: { origin: "https://epic.test" }, body: JSON.stringify({ solicitud, recepcionista }) }), AHORA)).json()
const cambio = { reserva: "r1", tipo: "cambiar", fecha: "2027-01-15", hora: "08:00", personas: "4", nota: "" }

test("el aviso llega cifrado y firmado, y solo a servicios de avisos conocidos", async () => {
  const mio = telefono("https://web.push.apple.com/abc")
  assert.equal((await guardarAparato(env, mio.suscripcion, DUENO, AHORA)).nuevo, true)
  assert.equal((await guardarAparato(env, mio.suscripcion, DUENO, AHORA)).nuevo, false)
  for (const malo of ["http://web.push.apple.com/a", "https://web.push.apple.com.malo.test/a", "https://malo.test/a", "https://localhost/a"])
    assert.equal(await guardarAparato(env, { ...mio.suscripcion, endpoint: malo }, DUENO, AHORA), null)
  assert.equal(await guardarAparato(env, undefined, DUENO, AHORA), null)
  const aviso = { titulo: "Nueva reserva de Los Altos", texto: "Ana, 2 pax", url: "/asistente?hoteles", etiqueta: "x" }
  assert.equal(await empujar(env, aviso), 1)
  assert.deepEqual(mio.abrir(empujes[0].cuerpo), aviso)
  const [, jwt, k] = /^vapid t=(.+), k=(.+)$/.exec(empujes[0].headers.Authorization)
  assert.equal(k, await llavePublica(env))
  const punto = Buffer.from(k, "base64url")
  const llave = createPublicKey({ key: { kty: "EC", crv: "P-256", x: punto.subarray(1, 33).toString("base64url"), y: punto.subarray(33).toString("base64url") }, format: "jwk" })
  const [cabeza, datos, firma] = jwt.split(".")
  assert.ok(verify("sha256", Buffer.from(`${cabeza}.${datos}`), { key: llave, dsaEncoding: "ieee-p1363" }, Buffer.from(firma, "base64url")))
  assert.equal(JSON.parse(Buffer.from(datos, "base64url")).aud, "https://web.push.apple.com")
})

test("olvida el aparato que ya no existe y no avisa a quien salió de Epic", async () => {
  await guardarAparato(env, telefono("https://fcm.googleapis.com/fcm/send/a").suscripcion, DUENO, AHORA)
  await guardarAparato(env, telefono("https://web.push.apple.com/b").suscripcion, "exempleado@epic.test", AHORA)
  respuestaPush = 410
  assert.equal(await empujar(env, { titulo: "a" }), 0)
  assert.equal(empujes.length, 1)
  assert.deepEqual(base.prepare("SELECT usuario FROM agente_aparatos").all().map(({ usuario }) => usuario), ["exempleado@epic.test"])
})

test("el hotel pide un cambio, Epic lo acepta y se puede deshacer", async () => {
  const mio = telefono("https://web.push.apple.com/abc")
  await guardarAparato(env, mio.suscripcion, DUENO, AHORA)
  const { reservas } = await pedir(cambio)
  assert.equal(reservas.find(({ id }) => id === "r1").solicitud.estado, "pendiente")
  assert.equal(una("r1").people, 2)
  assert.equal(mio.abrir(empujes[0].cuerpo).titulo, "The Falls pide un cambio")
  await avisarSolicitudes(env, AHORA)
  assert.deepEqual(correos.map(({ subject }) => subject), ["The Falls pide cambiar: Ana Mora, 14/01/2027"])
  assert.equal(await esperanRespuesta(env), 1)
  const { solicitudes: [esperando] } = await verHoteles(env, catalogos, DUENO, AHORA)
  assert.deepEqual(esperando.lineas.map(({ antes, despues }) => [antes, despues]), [["14/01/2027", "15/01/2027"], ["07:30", "08:00"], ["2", "4"]])
  assert.match(esperando.avisos.join(" "), /César Solano ya tiene otra salida ese día a las 09:00 \(T2\)/)
  await resolverSolicitud(env, catalogos, { id: esperando.id }, DUENO, "Dennis", AHORA)
  const fila = una("r1")
  assert.deepEqual([fila.date, fila.time, fila.people, fila.deposit_cents], ["2027-01-15", "08:00", 4, 4000])
  assert.equal(await esperanRespuesta(env), 0)
  await assert.rejects(resolverSolicitud(env, catalogos, { id: esperando.id }, DUENO, "Dennis", AHORA), /ya se respondió/)
  const [guardado] = await historial(env)
  await deshacer(env, { id: guardado.id }, DUENO, AHORA)
  assert.deepEqual([una("r1").date, una("r1").people, una("r1").deposit_cents], ["2027-01-14", 2, 2000])
})

test("cancelar, rechazar con motivo, reemplazar y retirar", async () => {
  await pedir(cambio)
  await pedir({ reserva: "r1", tipo: "cancelar", nota: "El huésped enfermó" })
  let { solicitudes } = await verHoteles(env, catalogos, DUENO, AHORA)
  assert.deepEqual(solicitudes.map(({ tipo }) => tipo), ["cancelar"])
  await assert.rejects(resolverSolicitud(env, catalogos, { id: solicitudes[0].id, motivo: " " }, DUENO, "Dennis", AHORA), /motivo/)
  await resolverSolicitud(env, catalogos, { id: solicitudes[0].id, motivo: "Ya se compró la entrada" }, DUENO, "Dennis", AHORA)
  assert.equal(una("r1").status, "confirmed")
  const { reservas } = await pedir({ reserva: "r1", tipo: "cancelar" })
  assert.equal(reservas.find(({ id }) => id === "r1").solicitud.estado, "pendiente")
  const despues = await pedir({ reserva: "r1", retirar: true })
  assert.equal(despues.reservas.find(({ id }) => id === "r1").solicitud.respuesta, "Ya se compró la entrada")
  await pedir({ reserva: "r1", tipo: "cancelar", nota: "Se va antes" })
  ;({ solicitudes } = await verHoteles(env, catalogos, DUENO, AHORA))
  await resolverSolicitud(env, catalogos, { id: solicitudes[0].id }, DUENO, "Dennis", AHORA)
  assert.deepEqual([una("r1").status, una("r1").note], ["cancelled", "Cancelación pedida por Luis: Se va antes"])
})

test("no acepta pedidos sobre reservas ajenas, canceladas o con datos imposibles", async () => {
  assert.match((await pedir({ ...cambio, reserva: "r2" })).aviso, /No encontré/)
  assert.match((await pedir({ ...cambio, reserva: "r3" })).aviso, /ya está cancelada/)
  assert.match((await pedir({ ...cambio, fecha: "2027-01-09" })).aviso, /ya pasaron/)
  assert.match((await pedir({ ...cambio, personas: "0" })).aviso, /personas/)
  assert.match((await pedir({ ...cambio, fecha: "2027-01-14", hora: "07:30", personas: "2" })).aviso, /Cambia la fecha/)
  assert.match((await pedir(cambio, "")).aviso, /nombre/)
  assert.equal(base.prepare("SELECT count(*) AS n FROM agente_solicitudes").get().n, 0)
})

test("pasa la voz a texto con los nombres de Epic a mano", async () => {
  const audio = `UklGR${"A".repeat(4000)}`
  let pedido
  env.AI = { run: async (_, datos) => ((pedido = datos), { text: " Pasa a Ana Mora para el viernes. " }) }
  assert.deepEqual(await escuchar(env, catalogos, { audio }, AHORA), { texto: "Pasa a Ana Mora para el viernes." })
  assert.equal(pedido.language, "es")
  assert.match(pedido.initial_prompt, /Ana Mora.*The Falls.*César Solano/)
  await assert.rejects(escuchar(env, catalogos, { audio: "hola" }, AHORA), /No se grabó/)
  env.AI = { run: async () => ({ text: "" }) }
  await assert.rejects(escuchar(env, catalogos, { audio }, AHORA), /No te escuché/)
})

test("el teléfono puede instalar Epic como app", async () => {
  const manifiesto = await (await archivoDeLaApp("/api/agente/epic.webmanifest")).json()
  assert.equal(manifiesto.display, "standalone")
  for (const { src } of manifiesto.icons) {
    const icono = Buffer.from(await (await archivoDeLaApp(src)).arrayBuffer())
    assert.equal(icono.subarray(1, 4).toString(), "PNG")
  }
  assert.equal(await archivoDeLaApp("/reservas"), null)
})

const enviarReserva = async (extra = {}, cuando = AHORA) =>
  (await atenderHotel(env, new Request(`https://epic.test/api/hotel/${codigo}`, { method: "POST", headers: { origin: "https://epic.test" }, body: JSON.stringify({ tour: "t1", fecha: "2027-01-12", hora: "07:30", cliente: "Eva Sol", personas: "2", recepcionista: "Luis", envio: "11111111-1111-4111-8111-111111111111", ...extra }) }), cuando)).json()

test("insiste si nadie responde, deja que el hotel avise otra vez y se calla al recibirla", async () => {
  base.exec("UPDATE tours SET price_cents = 6000")
  const mio = telefono("https://web.push.apple.com/abc"), min = 60_000
  await guardarAparato(env, mio.suscripcion, DUENO, AHORA)
  const id = "res_hotel_11111111-1111-4111-8111-111111111111"
  const { reservas } = await enviarReserva()
  assert.equal(reservas.find((una) => una.id === id).avisada, AHORA)
  assert.equal(mio.abrir(empujes[0].cuerpo).url, `/asistente?hoteles=${id}`)
  await insistir(env, AHORA + 5 * min)
  assert.equal(empujes.length, 1)
  await insistir(env, AHORA + 10 * min)
  assert.match(mio.abrir(empujes[1].cuerpo).texto, /Eva Sol, 2 pax.*Luis espera hace 10 min/)
  assert.match((await enviarReserva({ recordar: id }, AHORA + 12 * min)).aviso, /Espera 5 minutos/)
  await enviarReserva({ recordar: id }, AHORA + 16 * min)
  assert.equal(mio.abrir(empujes[2].cuerpo).titulo, "The Falls te avisa otra vez")
  await insistir(env, AHORA + 60 * min)
  assert.equal(empujes.length, 3)
  await responderPedido(env, catalogos, { reserva: id }, DUENO, "Dennis", AHORA + 61 * min)
  assert.match((await enviarReserva({ recordar: id }, AHORA + 70 * min)).aviso, /ya respondió/)
  assert.match((await enviarReserva({ recordar: "r2" }, AHORA)).aviso, /ya respondió/)
  const { enlaces: [enlace], suenan } = await verHoteles(env, catalogos, DUENO, AHORA)
  assert.deepEqual([enlace.enviadas, enlace.tarda, suenan.map((uno) => ({ ...uno }))], [1, 61 * min, [{ nombre: "Dennis", aparatos: 1 }]])
})

test("de noche no insiste, salvo que la salida esté cerca, y junta varias en un solo aviso", async () => {
  base.exec("UPDATE tours SET price_cents = 6000")
  const mio = telefono("https://web.push.apple.com/abc"), noche = Date.parse("2027-01-10T21:30:00-06:00")
  await guardarAparato(env, mio.suscripcion, DUENO, AHORA)
  await enviarReserva({}, noche)
  await enviarReserva({ cliente: "Max Paz", fecha: "2027-01-13", envio: "22222222-1111-4111-8111-111111111111" }, noche)
  await insistir(env, noche + 3600_000)
  assert.equal(empujes.length, 2)
  await enviarReserva({ cliente: "Isa Luz", fecha: "2027-01-11", envio: "33333333-1111-4111-8111-111111111111" }, noche)
  await insistir(env, noche + 3600_000)
  assert.match(mio.abrir(empujes[3].cuerpo).texto, /Isa Luz/)
  await insistir(env, Date.parse("2027-01-11T06:00:00-06:00"))
  assert.equal(mio.abrir(empujes[4].cuerpo).titulo, "3 envíos de hoteles sin responder")
  assert.equal(empujes.length, 5)
})

test("el hotel escribe sobre una reserva y Epic le responde sin tocarla", async () => {
  const mio = telefono("https://web.push.apple.com/abc")
  await guardarAparato(env, mio.suscripcion, DUENO, AHORA)
  assert.match((await pedir({ reserva: "r1", tipo: "mensaje", nota: "" })).aviso, /Escribe el mensaje/)
  const { reservas } = await pedir({ reserva: "r1", tipo: "mensaje", nota: "El huésped va tarde" })
  assert.deepEqual((({ tipo, estado, nota }) => [tipo, estado, nota])(reservas.find(({ id }) => id === "r1").solicitud), ["mensaje", "pendiente", "El huésped va tarde"])
  assert.equal(mio.abrir(empujes[0].cuerpo).titulo, "The Falls te escribió")
  assert.match(correos[0].subject, /The Falls escribe sobre Ana Mora/)
  assert.match((await pedir({ reserva: "r1", tipo: "mensaje", nota: "Otra cosa" })).aviso, /Avisar otra vez/)
  // Un cambio no borra el mensaje que nadie ha visto.
  await pedir({ reserva: "r1", tipo: "cancelar" })
  const { solicitudes } = await verHoteles(env, catalogos, DUENO, AHORA)
  assert.deepEqual(solicitudes.map(({ tipo }) => tipo), ["mensaje", "cancelar"])
  await pedir({ reserva: "r1", retirar: true })
  await resolverSolicitud(env, catalogos, { id: solicitudes[0].id, motivo: "Lo esperamos 10 minutos" }, DUENO, "Dennis", AHORA)
  const vista = (await (await atenderHotel(env, new Request(`https://epic.test/api/hotel/${codigo}`), AHORA)).json()).reservas.find(({ id }) => id === "r1").solicitud
  assert.deepEqual([vista.estado, vista.por, vista.respuesta], ["aceptada", "Dennis", "Lo esperamos 10 minutos"])
  assert.deepEqual([una("r1").status, una("r1").note, una("r1").people], ["confirmed", null, 2])
})

test("lo de un hotel sale una sola vez y pide sonar tres", async () => {
  const mio = telefono("https://web.push.apple.com/abc")
  await guardarAparato(env, mio.suscripcion, DUENO, AHORA)
  await pedir({ reserva: "r1", tipo: "mensaje", nota: "El huésped va tarde" })
  assert.equal(empujes.length, 1)
  assert.equal(mio.abrir(empujes[0].cuerpo).toques, 3)
})

test("el teléfono suena tres veces y deja un solo aviso; si no puede quitarlo, no lo repite", async () => {
  const guion = await (await archivoDeLaApp("/api/agente/avisos.js")).text()
  async function recibir(quita) {
    const oyentes = {}, visibles = [], informes = []
    let veces = 0
    const registro = {
      scope: "https://epic.test/",
      getNotifications: async () => [...visibles],
      showNotification: async (_, { tag }) => {
        const uno = { tag, close: () => quita && visibles.splice(visibles.indexOf(uno), 1) }
        veces++
        visibles.push(uno)
      },
    }
    new Function("addEventListener", "registration", "navigator", "setTimeout", "fetch", guion)((tipo, hacer) => (oyentes[tipo] = hacer), registro, {}, (hacer) => queueMicrotask(hacer), async (_, { body }) => informes.push(JSON.parse(body).sono))
    let espera
    oyentes.push({ data: { json: () => ({ titulo: "Nueva reserva", etiqueta: "a", toques: 3 }) }, waitUntil: (tarea) => (espera = tarea) })
    await espera
    return { veces, visibles: visibles.length, informe: informes[0] }
  }
  assert.deepEqual(await recibir(true), { veces: 3, visibles: 1, informe: { sonaron: 3, quedan: 0 } })
  assert.deepEqual(await recibir(false), { veces: 1, visibles: 1, informe: { sonaron: 1, quedan: 1 } })
})

const alHotel = async (cuerpo) =>
  (await atenderHotel(env, new Request(`https://epic.test/api/hotel/${codigo}`, { method: "POST", headers: { origin: "https://epic.test" }, body: JSON.stringify(cuerpo) }), AHORA)).json()

test("la recepción recibe un aviso cuando Epic aprueba o rechaza, solo de su hotel", async () => {
  const mio = telefono("https://web.push.apple.com/recepcion"), dueno = telefono("https://web.push.apple.com/dueno")
  await guardarAparato(env, dueno.suscripcion, DUENO, AHORA)
  assert.equal((await alHotel({ avisos: {} })).llave, await llavePublica(env))
  assert.ok((await alHotel({ avisos: { suscripcion: { ...mio.suscripcion, endpoint: "https://malo.test/a" } }, recepcionista: "Luis" })).aviso)
  await alHotel({ avisos: { suscripcion: mio.suscripcion }, recepcionista: "Luis" })
  await alHotel({ avisos: { suscripcion: mio.suscripcion }, recepcionista: "Luis" })
  assert.deepEqual(empujes.map(({ url }) => url), [mio.suscripcion.endpoint])
  // Lo que llegó al aparato de la recepción desde la última vez. Al dueño le sigue llegando lo suyo.
  const llego = () => empujes.splice(0).filter(({ url }) => url === mio.suscripcion.endpoint).map(({ cuerpo }) => mio.abrir(cuerpo))
  llego()

  const id = "res_hotel_11111111-1111-4111-8111-111111111111"
  await alHotel({ tour: "t1", fecha: "2027-01-20", hora: "07:30", cliente: "Eva Sol", personas: 2, recepcionista: "Luis", envio: id.slice(10) })
  assert.deepEqual(llego(), [])
  await responderPedido(env, catalogos, { reserva: id }, DUENO, "Dennis", AHORA)
  await responderPedido(env, catalogos, { reserva: id }, DUENO, "Dennis", AHORA)
  const [aprobada, ...otras] = llego()
  assert.equal(otras.length, 0)
  assert.deepEqual([aprobada.titulo, aprobada.url, aprobada.toques], ["Reserva aprobada", `/h/the-falls/${codigo}?reserva=${id}`, 3])
  await responderPedido(env, catalogos, { reserva: id, motivo: "Ese día no hay guía" }, DUENO, "Dennis", AHORA)
  assert.match(JSON.stringify(llego()), /Epic no puede tomar la reserva.*Ese día no hay guía/)

  await pedir(cambio)
  assert.deepEqual([una("r1").date, una("r1").people, llego()], ["2027-01-14", 2, []])
  const solicitud = () => base.prepare("SELECT id FROM agente_solicitudes WHERE estado = 'pendiente'").get().id
  await resolverSolicitud(env, catalogos, { id: solicitud(), motivo: "No hay cupo" }, DUENO, "Dennis", AHORA)
  assert.equal(una("r1").date, "2027-01-14")
  assert.match(JSON.stringify(llego()), /Cambio no aprobado.*No hay cupo/)
  await pedir({ reserva: "r1", tipo: "cancelar", nota: "" })
  assert.equal(una("r1").status, "confirmed")
  await resolverSolicitud(env, catalogos, { id: solicitud() }, DUENO, "Dennis", AHORA)
  assert.equal(una("r1").status, "cancelled")
  assert.equal(llego()[0].titulo, "Cancelación aprobada")

  await administrarEnlace(env, catalogos, { codigo, activo: false }, DUENO, AHORA)
  assert.equal(await avisarAlHotel(env, { id: "r1", hotel_id: "h1" }, { titulo: "x", texto: "x" }), 0)
  await administrarEnlace(env, catalogos, { codigo, activo: true }, DUENO, AHORA)
  assert.equal(await avisarAlHotel(env, { id: "r1", hotel_id: "h2" }, { titulo: "x", texto: "x" }), 0)
  await alHotel({ avisos: { quitar: mio.suscripcion.endpoint } })
  assert.equal(await avisarAlHotel(env, { id: "r1", hotel_id: "h1" }, { titulo: "x", texto: "x" }), 0)
})

test("en el enlace general cada aparato ve, pide y recibe solo lo suyo", async () => {
  const general = (await administrarEnlace(env, catalogos, { hotel: "*" }, DUENO, AHORA)).enlaces.find(({ general }) => general).codigo
  const [uno, otro] = ["aaaaaaaa-1111-4111-8111-111111111111", "bbbbbbbb-1111-4111-8111-111111111111"]
  const desde = async (aparato, cuerpo) =>
    (await atenderHotel(env, new Request(`https://epic.test/api/hotel/${general}`, {
      headers: { origin: "https://epic.test", ...(aparato && { "x-aparato": aparato }) }, ...(cuerpo && { method: "POST", body: JSON.stringify(cuerpo) }),
    }), AHORA)).json()
  const mio = telefono("https://web.push.apple.com/uno"), ajeno = telefono("https://web.push.apple.com/otro"), dueno = telefono("https://web.push.apple.com/dueno")
  await guardarAparato(env, dueno.suscripcion, DUENO, AHORA)
  await desde(uno, { avisos: { suscripcion: mio.suscripcion }, recepcionista: "Luis" })
  await desde(otro, { avisos: { suscripcion: ajeno.suscripcion }, recepcionista: "Sara" })
  const llego = (aparato) => empujes.filter(({ url }) => url === aparato.suscripcion.endpoint).map(({ cuerpo }) => aparato.abrir(cuerpo))
  empujes.length = 0

  base.exec("UPDATE tours SET price_cents = 6000")
  const inicio = await desde(uno)
  assert.deepEqual([inicio.general, inicio.hotel, inicio.reservas], [true, null, []])
  assert.ok(inicio.tours.length && inicio.tours.every(({ precio, deposito }) => !precio && !deposito))
  const datos = { tour: "t1", fecha: "2027-01-20", hora: "07:30", personas: 2 }
  assert.match((await desde(null, { ...datos, cliente: "Eva Sol", recepcionista: "Luis", envio: otro })).aviso, /modo privado/)
  // Una persona sola, sin hotel: queda sin hotel, con su nombre en el aviso y el lugar de recogida.
  const id = `res_hotel_${uno}`
  await desde(uno, { ...datos, cliente: "Eva Sol", recepcionista: "Luis", habitacion: "Casa azul, Quepos", envio: uno })
  assert.deepEqual([una(id).hotel_id, una(id).pickup_point, una(id).agent_id], [null, "Casa azul, Quepos", null])
  assert.equal(llego(dueno)[0].titulo, "Nueva reserva de Luis")
  // Con un hotel que Epic conoce queda en ese hotel, aunque lo escriba distinto, y con uno nuevo queda su nombre.
  await desde(otro, { ...datos, cliente: "Leo Mar", recepcionista: "Sara", empresa: "hotel falls", envio: otro })
  assert.equal(una(`res_hotel_${otro}`).hotel_id, "h1")
  const tercera = "cccccccc-1111-4111-8111-111111111111"
  await desde(otro, { ...datos, cliente: "Ivo Paz", recepcionista: "Sara", empresa: "Villas Nuevas", envio: tercera })
  assert.deepEqual([una(`res_hotel_${tercera}`).hotel_id, llego(dueno).at(-1).titulo], [null, "Nueva reserva de Villas Nuevas"])
  assert.match(una(`res_hotel_${tercera}`).note, /Hotel o empresa: Villas Nuevas/)

  assert.deepEqual((await desde(uno)).reservas.map(({ cliente }) => cliente), ["Eva Sol"])
  assert.deepEqual((await desde(otro)).reservas.map(({ cliente }) => cliente).sort(), ["Ivo Paz", "Leo Mar"])
  assert.deepEqual((await desde(null)).reservas, [])
  assert.deepEqual((await desde("%")).reservas, [])
  const panel = await verHoteles(env, catalogos, DUENO, AHORA)
  assert.deepEqual(panel.pedidos.map(({ hotel }) => hotel).sort(), ["Luis", "The Falls", "Villas Nuevas"])

  // Nadie pide cambios ni recordatorios de lo ajeno, y lo propio espera la aprobación.
  const cancelar = { solicitud: { reserva: id, tipo: "cancelar", nota: "" }, recepcionista: "Luis" }
  assert.ok((await desde(otro, cancelar)).aviso)
  assert.ok((await desde(otro, { recordar: id })).aviso)
  empujes.length = 0
  await desde(uno, cancelar)
  assert.equal(una(id).status, "confirmed")
  assert.match(llego(dueno)[0].titulo, /^Luis /)
  empujes.length = 0
  await responderPedido(env, catalogos, { reserva: id }, DUENO, "Dennis", AHORA)
  assert.deepEqual([llego(mio)[0].titulo, llego(mio)[0].url, llego(ajeno)], ["Reserva aprobada", `/h/reservas/${general}?reserva=${id}`, []])
  await resolverSolicitud(env, catalogos, { id: base.prepare("SELECT id FROM agente_solicitudes").get().id }, DUENO, "Dennis", AHORA)
  assert.equal(una(id).status, "cancelled")
  assert.deepEqual([llego(mio).at(-1).titulo, llego(ajeno)], ["Cancelación aprobada", []])
  const manifiesto = await (await archivoDeLaApp(`/api/agente/h/reservas/${general}.webmanifest`, uno)).json()
  assert.equal(manifiesto.start_url, `/h/reservas/${general}?a=${uno}`)
})

const cliente = (id, minutosAtras, datos, extra = {}) => {
  const fila = { id, remitente: "info@epicadventurescr.com", asunto: `New reservation request — ${datos?.cliente}`, cuerpo: "x", recibido_en: AHORA - minutosAtras * 60_000, estado: "revisar", motivo: "Falta: hora.", datos: JSON.stringify(datos), ...extra }
  base.prepare(`INSERT INTO agente_correos (${Object.keys(fila)}) VALUES (${Object.keys(fila).map(() => "?")})`).run(...Object.values(fila))
}
const pide = { tipo: "reserva", tours: ["Manuel Antonio"], fecha: "2027-01-19", hora: null, cliente: "Karl Prueba", personas: 2, telefono: "+491700000000", correo: "Karl@example.com" }

test("cada cliente sin responder suena una vez con todos los que esperan, e insiste hasta que alguien responde", async () => {
  const mio = telefono("https://web.push.apple.com/dueno")
  await guardarAparato(env, mio.suscripcion, DUENO, AHORA)
  const llego = () => empujes.splice(0).map(({ cuerpo }) => mio.abrir(cuerpo))
  cliente("c1", 60, pide)
  cliente("c2", 20, { ...pide, fecha: "2027-01-20", correo: "karl@example.com" })
  cliente("viejo", 60, { ...pide, fecha: "2027-01-05", correo: "pasado@example.com" })
  await avisarClientes(env, AHORA)
  const [primero, ...mas] = llego()
  assert.equal(mas.length, 0)
  assert.deepEqual([primero.titulo, primero.url, primero.toques], ["Cliente nuevo: Karl Prueba", "/asistente?control=c2", 3])
  assert.match(primero.texto, /Manuel Antonio, 19\/01\/2027 o 20\/01\/2027, 2 pax\. Escribió hace 1 h\./)
  await avisarClientes(env, AHORA + 5 * 60_000)
  assert.equal(llego().length, 0)
  await avisarClientes(env, AHORA + 16 * 60_000)
  assert.equal(llego()[0].titulo, "Karl Prueba sigue esperando")
  cliente("c3", -20, { ...pide, tipo: "respuesta", cliente: "Eva", correo: "eva@example.com", respuesta: "What is the price?" })
  await avisarClientes(env, AHORA + 21 * 60_000)
  const [nuevo] = llego()
  assert.equal(nuevo.titulo, "Te escribió Eva")
  assert.match(nuevo.texto, /What is the price\?.*Otro cliente sigue esperando/)

  const control = await verControl(env, catalogos, DUENO, AHORA + 21 * 60_000)
  assert.deepEqual(control.esperan.map((uno) => [uno.cliente, uno.whatsapp, uno.ids.length]), [["Karl Prueba", "491700000000", 2], ["Eva", "491700000000", 1]])
  assert.deepEqual(control.solicitudes.map(({ id }) => id), ["viejo"])
  const luego = await atenderCliente(env, catalogos, { id: "c1" }, DUENO, "Dennis", AHORA + 22 * 60_000)
  assert.deepEqual(luego.esperan.map(({ cliente }) => cliente), ["Eva"])
  assert.deepEqual(luego.solicitudes.map(({ id }) => id).sort(), ["c1", "c2", "viejo"])
  // De noche espera a las 6, y una respuesta atendida ya no queda pendiente de registrar.
  await avisarClientes(env, Date.parse("2027-01-10T23:00:00-06:00"))
  assert.equal(llego().length, 0)
  await avisarClientes(env, Date.parse("2027-01-11T06:05:00-06:00"))
  assert.equal(llego()[0].titulo, "Eva sigue esperando")
  await atenderCliente(env, catalogos, { id: "c3" }, DUENO, "Dennis", AHORA + 86_400_000)
  assert.equal(base.prepare("SELECT estado FROM agente_correos WHERE id = 'c3'").get().estado, "descartado")
})
