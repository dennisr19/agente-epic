import { loNuevo, solicitudDe } from "./clientes.js"
import { timbrar } from "./empuje.js"
import { leerReserva } from "./ia.js"
import { refrescar } from "./refrescar.js"
import { simplificar } from "./texto.js"
import { fechaLegible, momentoSalida } from "./tiempo.js"

/** Nombres del formulario de la página web y su tour en el catálogo de Epic. */
const NOMBRES_WEB = {
  "Manuel Antonio National Park Guided Walk": "Manuel Antonio",
  "Rainmaker Guided Walk": "Rainmaker",
  "Corcovado National Park from Manuel Antonio": "One day corcovado",
  "Damas Mangroves by boat": "Bote al Manglar Día",
  "Damas Mangroves by night": "Bote Nocturno al Manglar",
  "Damas Mangroves by Kayak": "Kayak al Manglar",
  "Nauyaca Waterfalls": "Nauyaca Waterfalls Tour",
  "Night Walk": "Nocturno en Sukia",
  "Caminata Guiada por el Parque Nacional Manuel Antonio": "Manuel Antonio",
  "Caminata Guiada en Rainmaker": "Rainmaker",
  "Parque Nacional Corcovado desde Manuel Antonio": "One day corcovado",
  "Manglares de Damas en bote": "Bote al Manglar Día",
  "Manglares de Damas de noche": "Bote Nocturno al Manglar",
  "Manglares de Damas en Kayak": "Kayak al Manglar",
  "Cataratas Nauyaca": "Nauyaca Waterfalls Tour",
  "Caminata Nocturna": "Nocturno en Sukia",
  "Tour de Kayak de Mar": "Sea Kayaking Tour",
  // Los nombres de la página desde diciembre de 2026.
  "Manuel Antonio National Park Guided Tour": "Manuel Antonio",
  "Rainmaker Park Nature Hike": "Rainmaker",
  "Isla Damas Mangrove Boat Tour": "Bote al Manglar Día",
  "Damas Mangroves Night Tour": "Bote Nocturno al Manglar",
  "Mangroves Kayak Tour": "Kayak al Manglar",
  "Nauyaca Waterfalls Day Tour": "Nauyaca Waterfalls Tour",
  "Manuel Antonio Night Walk": "Nocturno en Sukia",
  "Tour Guiado del Parque Nacional Manuel Antonio": "Manuel Antonio",
  "Caminata por el Parque Rainmaker": "Rainmaker",
  "Tour en Bote por los Manglares de Isla Damas": "Bote al Manglar Día",
  "Tour Nocturno por los Manglares de Damas": "Bote Nocturno al Manglar",
  "Tour en Kayak por los Manglares de Damas": "Kayak al Manglar",
  "Tour de Día a las Cataratas Nauyaca": "Nauyaca Waterfalls Tour",
  "Caminata Nocturna en Manuel Antonio": "Nocturno en Sukia",
}
const alias = new Map(
  Object.entries(NOMBRES_WEB).map(([web, epic]) => [simplificar(web), simplificar(epic)]),
)

/** Más personas de las que lleva un solo guía. */
const GRUPO_GRANDE = 15
const ANTICIPACION = 12 * 60 * 60 * 1000

const nocheEnviada = async (env, fecha) =>
  Boolean(await env.DB.prepare("SELECT fecha FROM agente_noches WHERE fecha = ?1 UNION SELECT fecha FROM agente_autorizaciones WHERE fecha = ?1").bind(fecha).first())

function buscar(catalogo, nombre) {
  if (!nombre) return undefined
  const clave = simplificar(nombre)
  return catalogo.find((fila) => simplificar(fila.name) === (alias.get(clave) ?? clave))
}

const autorizado = (env, remitente) =>
  (env.REMITENTES ?? "")
    .split(",")
    .map((valor) => valor.trim().toLowerCase())
    .filter(Boolean)
    .some((valor) => (valor.includes("@") ? remitente === valor : remitente.endsWith(`@${valor}`)))

async function repetida(env, datos, tour) {
  const { results } = await env.DB.prepare(
    `SELECT code, customer_name, note FROM reservations WHERE organization_id = ? AND date = ? AND tour_id = ?
     AND status <> 'cancelled'`,
  )
    .bind(env.ORGANIZACION_ID, datos.fecha, tour.id)
    .all()
  const palabras = (nombre) => simplificar(nombre ?? "").split(" ")
  const nombre = palabras(datos.cliente)
  // "Ana Pérez" y "Ana Perez Mora" son la misma persona; el correo o el teléfono también la delatan.
  return results.find(({ customer_name, note }) => {
    const otro = palabras(customer_name)
    const [corto, largo] = nombre.length < otro.length ? [nombre, otro] : [otro, nombre]
    const mismoDato = [datos.correo, datos.telefono].some((dato) => dato && note?.toLowerCase().includes(dato.toLowerCase()))
    return mismoDato || (corto.length > 1 ? corto.every((palabra) => largo.includes(palabra)) : nombre.join(" ") === otro.join(" "))
  })
}

/** Que la hora esté escrita en el correo: un modelo puede inventar la que falta. */
function horaEscrita(cuerpo, hora) {
  const [horas, minutos] = hora.split(":")
  const h = `(?<!\\d)0?(?:${Number(horas)}|${Number(horas) % 12 || 12})`
  const suelta = minutos === "00" ? `|${h}\\s*[ap]\\.?\\s?m` : ""
  return new RegExp(`${h}\\s?[:.h]\\s?${minutos}(?!\\d)${suelta}`, "i").test(cuerpo)
}

/** Que el tour ya haya salido otras veces cerca de esa hora: el cliente la elige sin saber el horario. */
async function horaHabitual(env, tour, hora) {
  if (/noct/i.test(tour.name) && hora < "16:00") return false
  const minutos = (campo) => `(substr(${campo}, 1, 2) * 60 + substr(${campo}, 4, 2))`
  const fila = await env.DB.prepare(
    `SELECT count(*) AS veces FROM reservations WHERE organization_id = ?1 AND tour_id = ?2
     AND status <> 'cancelled' AND abs(${minutos("time")} - ${minutos("?3")}) <= 15`,
  )
    .bind(env.ORGANIZACION_ID, tour.id, hora)
    .first()
  return fila.veces >= 2
}

async function motivoDeRevision(env, correo, datos, tour, ahora) {
  if (!datos) return "No se pudo leer el correo."
  if (datos.tipo === "otro") return "No parece una reserva nueva."
  if (datos.tours.length > 1) return `Pide varios tours: ${datos.tours.join(", ")}.`
  const falta = [
    [tour, datos.tours[0] ? `tour en el catálogo (escribió "${datos.tours[0]}")` : "tour"],
    [datos.fecha, "fecha"],
    [datos.hora, "hora"],
    [datos.cliente, "nombre"],
    [datos.personas, "cantidad de personas"],
  ].flatMap(([valor, nombre]) => (valor ? [] : [nombre]))
  if (falta.length) return `Falta: ${falta.join(", ")}.`
  const salida = momentoSalida(datos.fecha, datos.hora)
  if (!salida) return "La fecha o la hora no son válidas."
  if (salida <= ahora) return "La salida ya pasó."
  if (!horaEscrita(correo.cuerpo, datos.hora)) return "La hora no está clara en el correo."
  if (!autorizado(env, correo.remitente)) return "El remitente no está autorizado."
  if (!(await horaHabitual(env, tour, datos.hora))) return `${tour.name} no suele salir a las ${datos.hora}.`
  if (datos.duda) return datos.duda
  if (datos.personas > GRUPO_GRANDE) return `Es un grupo de ${datos.personas} personas: confirma cupo y guías.`
  const igual = await repetida(env, datos, tour)
  if (igual) return `Parece repetida: ya existe la reserva ${igual.code} de ${igual.customer_name}.`
  if (salida - ahora < ANTICIPACION || (await nocheEnviada(env, datos.fecha)))
    return "La operación de ese día ya se preparó o la salida está muy cerca. Regístrala y avisa al guía."
  return null
}

/** Una respuesta que no se puede unir sola con su solicitud. */
function motivoDeRespuesta(correo, solicitud) {
  if (correo.remitente !== solicitud.destino) return `Respondieron la pregunta del agente desde otro correo: ${correo.remitente || "remitente sin verificar"}.`
  if (solicitud.estado !== "revisar") return "El cliente volvió a escribir sobre una solicitud que ya se atendió."
  return null
}

const cerrar = (env, id, estado, motivo, datos, reserva, ahora) =>
  env.DB.prepare(
    `UPDATE agente_correos SET estado = ?, motivo = ?, datos = ?, reserva_id = ?, procesado_en = ?
     WHERE id = ? AND estado = 'pendiente'`,
  ).bind(estado, motivo, JSON.stringify(datos), reserva, ahora, id)

function crear(env, correo, datos, tour, hotel, ahora, solicitud) {
  const id = `res_agente_${correo.id}`
  const nota = [
    "Reserva creada por el agente desde un correo.",
    datos.telefono && `Teléfono: ${datos.telefono}.`,
    datos.correo && `Correo: ${datos.correo}.`,
    datos.notas,
  ]
  // El consecutivo se calcula dentro del INSERT: dos altas a la vez no toman el mismo.
  return env.DB.batch([
    env.DB.prepare(
      `INSERT INTO reservations (id, organization_id, code, date, time, customer_name, people,
         tour_id, hotel_id, pickup_point, note, payment_pending, status)
       SELECT ?1, ?2, 'T' || (coalesce(max(cast(substr(code, 2) AS integer)), 0) + 1),
         ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, 'confirmed'
       FROM reservations WHERE organization_id = ?2 AND code LIKE 'T%'`,
    ).bind(
      id,
      env.ORGANIZACION_ID,
      datos.fecha,
      datos.hora,
      datos.cliente,
      datos.personas,
      tour.id,
      hotel?.id ?? null,
      hotel ? null : datos.hotel,
      nota.filter(Boolean).join(" "),
    ),
    cerrar(env, correo.id, "reservado", null, datos, id, ahora),
    ...(solicitud
      ? [env.DB.prepare("UPDATE agente_correos SET estado = 'reservado', motivo = NULL, reserva_id = ? WHERE id = ? AND estado = 'revisar'").bind(id, solicitud.id)]
      : []),
  ])
}

/** Lo que no viene de la página: un cliente que contesta, o alguien que pide un tour escribiendo directo. Lo demás se descarta sin guardar su texto. */
async function sinFormulario(env, correo, tours, ahora) {
  const descartar = (motivo) =>
    env.DB.batch([cerrar(env, correo.id, "descartado", motivo, null, null, ahora), env.DB.prepare("UPDATE agente_correos SET cuerpo = '' WHERE id = ?").bind(correo.id)])
  if (!correo.remitente || autorizado(env, correo.remitente) || /^(no-?reply|noreply|mailer-daemon|postmaster|notifications?)\b/.test(correo.remitente)) return descartar("Es una respuesta o un reenvío.")
  const previa = await env.DB.prepare(
    "SELECT datos FROM agente_correos WHERE lower(json_extract(datos, '$.correo')) = ? AND id <> ? AND recibido_en <= ? ORDER BY recibido_en DESC LIMIT 1",
  )
    .bind(correo.remitente, correo.id, correo.recibido_en)
    .first()
  if (previa) {
    const datos = { ...JSON.parse(previa.datos), tipo: "respuesta", respuesta: loNuevo(correo.cuerpo).slice(0, 600) }
    // El dueño ya tiene ese correo en su buzón: aquí suena en el teléfono, sin mandarle otro.
    await cerrar(env, correo.id, "revisar", "El cliente escribió otra vez.", datos, null, ahora).run()
    return env.DB.prepare("UPDATE agente_correos SET avisado_en = ? WHERE id = ?").bind(ahora, correo.id).run()
  }
  const datos = await leerReserva(env, correo)
  if (datos?.tipo !== "reserva" || !datos.tours.length) return descartar("No es una solicitud de tour.")
  datos.tour_id = buscar(tours, datos.tours[0])?.id ?? null
  datos.correo = correo.remitente
  datos.cliente ??= correo.remitente
  await cerrar(env, correo.id, "revisar", "Escribió directo al correo, sin pasar por la página.", datos, null, ahora).run()
}

/** Cada correo termina en una reserva, en el aviso al dueño o descartado por publicidad. */
export async function procesarCorreos(env, ahora) {
  if (!env.OPENROUTER_API_KEY) return
  const { results: correos } = await env.DB.prepare(
    "SELECT * FROM agente_correos WHERE estado = 'pendiente' ORDER BY recibido_en LIMIT 5",
  ).all()
  if (!correos.length) return
  const catalogo = (tabla) =>
    env.DB.prepare(`SELECT id, name FROM ${tabla} WHERE organization_id = ? AND active = 1`)
      .bind(env.ORGANIZACION_ID)
      .all()
  const [tours, hoteles] = await Promise.all([catalogo("tours"), catalogo("hotels")])
  for (let correo of correos) {
    let solicitud = null
    // Las respuestas de una conversación ya empezada no son solicitudes nuevas, salvo las que preguntó el agente.
    if (!/^\s*new reservation/i.test(correo.asunto)) {
      solicitud = await solicitudDe(env, correo)
      const problema = solicitud && motivoDeRespuesta(correo, solicitud)
      if (problema) {
        await cerrar(env, correo.id, "revisar", problema, JSON.parse(solicitud.datos), null, ahora).run()
        continue
      }
      if (!solicitud) {
        await sinFormulario(env, correo, tours.results, ahora)
        continue
      }
      await env.DB.prepare("UPDATE agente_preguntas SET respondida_en = ? WHERE codigo = ?").bind(ahora, solicitud.codigo).run()
      // La solicitud y su respuesta se leen juntas, como un solo correo de la página.
      correo = {
        ...correo,
        remitente: solicitud.remitente,
        asunto: solicitud.asunto,
        cuerpo: `${solicitud.cuerpo}\n\nLater reply from the same customer, which completes the request:\n${loNuevo(correo.cuerpo)}`,
      }
    }
    const datos = await leerReserva(env, correo)
    if (datos?.tipo === "publicidad") {
      await cerrar(env, correo.id, "descartado", "Publicidad.", datos, null, ahora).run()
      continue
    }
    if (/^((test|prueba)\b|asdf( asdf)*$)/.test(simplificar(datos?.cliente ?? ""))) {
      await cerrar(env, correo.id, "descartado", "Es una prueba del formulario.", datos, null, ahora).run()
      continue
    }
    const tour = buscar(tours.results, datos?.tours[0])
    if (datos) datos.tour_id = tour?.id ?? null
    const motivo = await motivoDeRevision(env, correo, datos, tour, ahora)
    if (motivo) await cerrar(env, correo.id, "revisar", motivo, datos, null, ahora).run()
    else {
      await crear(env, correo, datos, tour, buscar(hoteles.results, datos.hotel), ahora, solicitud)
      await refrescar(env)
      // Ya sonó con la reserva hecha: si nadie le confirma al cliente, vuelve a sonar con los que esperan.
      await timbrar(env, { titulo: `Reserva de la página: ${datos.cliente}`, texto: `${datos.personas} pax. ${tour.name}, ${fechaLegible(datos.fecha)}, ${datos.hora}. Ya está en Epic. Falta confirmarle al cliente.`, url: `/asistente?control=${correo.id}`, etiqueta: "clientes" })
      await env.DB.prepare("UPDATE agente_correos SET sono_en = ?, avisos = 1 WHERE id = ?").bind(ahora, correo.id).run()
    }
  }
}
