import { enviarCorreo, puedeAvisar } from "./avisos.js"
import { asegurarEquipo } from "./mapa.js"
import { escaparHtml, numeroWhatsApp, simplificar } from "./texto.js"
import { enCostaRica, fechaLegible, sumarDias } from "./tiempo.js"

/** Meta limita el mensaje a 1.024 caracteres; esto deja aire para el texto fijo. */
const LIMITE_TOURS = 800

const whatsappListo = (env) =>
  Boolean(env.WHATSAPP_TOKEN && env.WHATSAPP_NUMERO_ID && env.WHATSAPP_VERSION && env.WHATSAPP_PLANTILLA)

/** "Cesar & Vega" son dos guías: cada uno se busca por su nombre entre los guías activos. */
function separarEquipo(fila, guias) {
  if (!fila.guia?.includes("&")) return [fila]
  return fila.guia.split("&").map((nombre) => {
    const palabra = simplificar(nombre)
    const iguales = guias.filter(({ name }) => ` ${simplificar(name)} `.includes(` ${palabra} `))
    const guia = iguales.length === 1 ? iguales[0] : { id: `${fila.guia_id}:${palabra}`, name: nombre.trim(), phone: null }
    return { ...fila, guia_id: guia.id, guia: guia.name, telefono: guia.phone }
  })
}

export async function salidas(env, fecha) {
  const { results } = await env.DB.prepare(
    `SELECT r.id, r.code, r.date, r.time, r.tour_id, r.customer_name AS cliente, r.people, r.pickup_point, t.name AS tour, h.name AS hotel,
       d.name AS conductor, d.id AS chofer_id, d.phone AS telefono_chofer, g.id AS guia_id, g.name AS guia, g.phone AS telefono
     FROM reservations r
     LEFT JOIN tours t ON t.id = r.tour_id
     LEFT JOIN hotels h ON h.id = r.hotel_id
     LEFT JOIN drivers d ON d.id = r.driver_id
     LEFT JOIN guides g ON g.id = r.guide_id AND lower(trim(g.name)) <> 'pendiente'
     WHERE r.organization_id = ? AND r.date = ? AND r.status = 'confirmed'
     ORDER BY r.time, r.code`,
  )
    .bind(env.ORGANIZACION_ID, fecha)
    .all()
  const { results: guias } = await env.DB.prepare(
    "SELECT id, name, phone FROM guides WHERE organization_id = ? AND active = 1 AND name NOT LIKE '%&%'",
  )
    .bind(env.ORGANIZACION_ID)
    .all()
  return results.map((fila) => ({ ...fila, equipo: separarEquipo(fila, guias) }))
}

/** En una sola línea: las variables de una plantilla de Meta no admiten saltos. */
const describir = (salida) =>
  [
    salida.time || "Hora por confirmar",
    salida.tour ?? "tour por confirmar",
    salida.cliente,
    `${salida.people} pax`,
    salida.hotel && `hotel ${salida.hotel}`,
    salida.pickup_point && `recogida ${salida.pickup_point}`,
    salida.conductor && `chofer ${salida.conductor}`,
  ]
    .filter(Boolean)
    .join(", ")
    .replace(/\s+/g, " ")

/** La operación de un día en un solo mensaje, para quien la pide desde el chat. */
export async function resumenDelDia(env, fecha) {
  const filas = await salidas(env, fecha)
  if (!filas.length) return null
  const grupos = new Map()
  for (const fila of filas) {
    const titulo = `${fila.time || "Hora por confirmar"} ${fila.tour?.trim() ?? "Tour por confirmar"}`
    grupos.set(titulo, [...(grupos.get(titulo) ?? []), fila])
  }
  const reservas = `${filas.length} ${filas.length === 1 ? "reserva" : "reservas"}`
  return [
    `*Operación del ${fechaLegible(fecha)}*\n${reservas}, ${filas.reduce((suma, { people }) => suma + people, 0)} pax`,
    ...[...grupos].map(([titulo, suyas]) =>
      [
        `*${titulo}*`,
        ...suyas.map((fila) =>
          [
            `${fila.cliente}, ${fila.people} pax`,
            fila.hotel,
            fila.pickup_point && `recogida ${fila.pickup_point}`,
            fila.guia ? `guía ${fila.guia}` : "SIN GUÍA",
            fila.conductor && `chofer ${fila.conductor}`,
          ]
            .filter(Boolean)
            .join(", "),
        ),
      ].join("\n"),
    ),
  ].join("\n\n")
}

/** Un guía con muchos tours recibe varios mensajes antes que uno cortado. */
function repartir(filas) {
  const partes = []
  for (const fila of filas) {
    const texto = describir(fila).slice(0, LIMITE_TOURS)
    const ultima = partes.at(-1)
    if (ultima && ultima.length + texto.length + 3 <= LIMITE_TOURS) partes[partes.length - 1] = `${ultima} | ${texto}`
    else partes.push(texto)
  }
  return partes
}

function porGuia(filas) {
  const grupos = new Map()
  for (const fila of filas.flatMap(({ equipo }) => equipo)) {
    if (fila.guia_id) grupos.set(fila.guia_id, [...(grupos.get(fila.guia_id) ?? []), fila])
  }
  return grupos
}

/** A la hora fijada, una vez por noche, deja lista la operación de mañana para que el dueño la autorice. */
export async function prepararNoche(env, ahora) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(env.HORA_GUIAS ?? "")) return
  // Sin forma de avisar, la noche quedaría marcada como hecha sin que nadie se entere.
  if (!puedeAvisar(env)) return
  const { fecha: hoy, hora } = enCostaRica(ahora)
  if (hora < env.HORA_GUIAS) return
  await env.DB.prepare("INSERT INTO agente_noches (fecha, creado_en) VALUES (?, ?) ON CONFLICT DO NOTHING")
    .bind(sumarDias(hoy, 1), ahora)
    .run()
}

const SIN_SALIDAS = "ya no tienes salidas asignadas ese día"

/** Un mensaje por guía con lo que está guardado en Epic, comparado con lo último que se autorizó. */
async function mensajesPorGuia(env, fecha) {
  // Primero los enlaces: si se crearan después, el mensaje ya autorizado parecería cambiado.
  await asegurarEquipo(env, Date.now())
  const [filas, { results: envios }, { results: equipo }] = await Promise.all([
    salidas(env, fecha),
    env.DB.prepare("SELECT * FROM agente_envios WHERE fecha = ? ORDER BY id").bind(fecha).all(),
    env.DB.prepare("SELECT codigo, persona_id FROM agente_equipo WHERE tipo = 'guia'").all(),
  ])
  const grupos = porGuia(filas)
  // Quien ya recibió su operación y se quedó sin salidas también tiene que saberlo.
  for (const { guia_id, estado, abierto_en } of envios)
    if (!grupos.has(guia_id) && (estado === "enviado" || abierto_en)) grupos.set(guia_id, [])
  return [...grupos].map(([id, suyas]) => {
    const previos = envios.filter(({ guia_id }) => guia_id === id)
    const guia = suyas[0]?.guia ?? JSON.parse(previos[0].valores)[0]
    const telefono = suyas.length ? numeroWhatsApp(suyas[0].telefono) : previos[0].telefono
    const partes = suyas.length ? repartir(suyas) : [SIN_SALIDAS]
    const suyo = suyas.length && equipo.find(({ persona_id }) => persona_id === id)
    const mensajes = partes.map((parte) => ({
      valores: [guia, fechaLegible(fecha), parte],
      texto: [
        `Hola ${guia}. Esta es tu operación de Epic Adventures para el ${fechaLegible(fecha)}:`,
        ...parte.split(" | "),
        ...(suyo ? [`Tu enlace para ver tus tours, marcar a quién recogiste y compartir tu ubicación durante el tour, sin instalar nada: ${new URL(env.PANEL).origin}/guia/${suyo.codigo}`] : []),
        "Por favor, confirma que la recibiste.",
      ].join("\n"),
    }))
    const igual =
      previos.length === mensajes.length &&
      mensajes.every(({ texto }) => previos.some((previo) => previo.texto === texto && previo.telefono === telefono))
    return { id, guia, telefono, mensajes, previos, igual }
  })
}

/** Lo que ve el panel: si está autorizada, y cómo va el mensaje de cada guía. */
export async function verEnvios(env, fecha) {
  const [grupos, autorizada] = await Promise.all([
    mensajesPorGuia(env, fecha),
    env.DB.prepare("SELECT usuario, autorizado_en FROM agente_autorizaciones WHERE fecha = ?").bind(fecha).first(),
  ])
  return {
    autorizada,
    automatico: whatsappListo(env),
    envios: grupos.map(({ id, guia, telefono, mensajes, previos, igual }) => ({
      id,
      guia,
      telefono,
      texto: mensajes.map(({ texto }) => texto).join("\n\n"),
      estado: !telefono
        ? "sin_telefono"
        : !igual
          ? "por_autorizar"
          : previos.every(({ estado }) => estado === "enviado")
            ? "enviado"
            : previos.some(({ estado }) => estado === "manual")
              ? previos.every(({ abierto_en }) => abierto_en) ? "abierto" : "manual"
              : "enviando",
    })),
  }
}

/** La autorización del dueño: solo entonces se crean los envíos, y solo para quien tiene algo nuevo. */
export async function autorizarEnvios(env, fecha, usuario, ahora) {
  const estado = whatsappListo(env) ? "pendiente" : "manual"
  const nuevos = (await mensajesPorGuia(env, fecha)).filter(
    ({ telefono, igual, previos }) =>
      telefono && (!igual || (estado === "pendiente" && previos.some((previo) => previo.estado === "manual" && !previo.abierto_en))),
  )
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO agente_autorizaciones (fecha, usuario, autorizado_en) VALUES (?1, ?2, ?3)
       ON CONFLICT (fecha) DO UPDATE SET usuario = ?2, autorizado_en = ?3`,
    ).bind(fecha, usuario, ahora),
    ...nuevos.flatMap(({ id, telefono, mensajes }) => [
      env.DB.prepare("DELETE FROM agente_envios WHERE fecha = ? AND guia_id = ?").bind(fecha, id),
      ...mensajes.map(({ texto, valores }, indice) =>
        env.DB.prepare(
          `INSERT INTO agente_envios (id, fecha, guia_id, telefono, texto, valores, estado, creado_en)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(`${fecha}:${id}:${indice}`, fecha, id, telefono, texto, JSON.stringify(valores), estado, ahora),
      ),
    ]),
  ])
  await enviarGuias(env)
}

export const marcarAbierto = (env, fecha, guia, ahora) =>
  env.DB.prepare("UPDATE agente_envios SET abierto_en = ? WHERE fecha = ? AND guia_id = ? AND estado = 'manual'")
    .bind(ahora, fecha, guia)
    .run()

/** Envía por la plantilla aprobada. Lo que falle pasa a envío manual: nunca se reintenta solo. */
export async function enviarGuias(env) {
  if (!whatsappListo(env)) return
  const { results } = await env.DB.prepare(
    "SELECT * FROM agente_envios WHERE estado = 'pendiente' ORDER BY creado_en LIMIT 15",
  ).all()
  for (const envio of results) {
    const marcar = (estado) =>
      env.DB.prepare("UPDATE agente_envios SET estado = ? WHERE id = ?").bind(estado, envio.id).run()
    const tomado = await env.DB.prepare(
      "UPDATE agente_envios SET estado = 'enviando' WHERE id = ? AND estado = 'pendiente' RETURNING id",
    )
      .bind(envio.id)
      .first()
    if (!tomado) continue
    let estado = "enviado"
    try {
      const respuesta = await fetch(
        `https://graph.facebook.com/${env.WHATSAPP_VERSION}/${encodeURIComponent(env.WHATSAPP_NUMERO_ID)}/messages`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: envio.telefono,
            type: "template",
            template: {
              name: env.WHATSAPP_PLANTILLA,
              language: { code: env.WHATSAPP_IDIOMA || "es" },
              components: [
                { type: "body", parameters: JSON.parse(envio.valores).map((text) => ({ type: "text", text })) },
              ],
            },
          }),
          signal: AbortSignal.timeout(15_000),
        },
      )
      if (!respuesta.ok) throw new Error(`Meta HTTP ${respuesta.status}`)
    } catch (error) {
      console.error(JSON.stringify({ evento: "guia:sin-enviar", id: envio.id, error: String(error) }))
      estado = "manual"
    }
    await marcar(estado)
  }
}

const lista = (filas) => `<ul>${filas.map((fila) => `<li>${escaparHtml(describir(fila))}</li>`).join("")}</ul>`

/** El correo de la noche al dueño: quién lleva qué y lo que quedó sin resolver. */
export async function avisarNoche(env, ahora, fallas = []) {
  if (!puedeAvisar(env)) return
  const { fecha: hoy } = enCostaRica(ahora)
  const noche = await env.DB.prepare(
    "SELECT fecha FROM agente_noches WHERE avisado_en IS NULL AND fecha >= ? ORDER BY fecha LIMIT 1",
  )
    .bind(hoy)
    .first()
  if (!noche) return
  const { fecha } = noche
  const { autorizada, envios } = await verEnvios(env, fecha)
  const completa = autorizada && envios.every(({ estado }) => estado !== "por_autorizar")
  const { results: correos } = await env.DB.prepare(
    "SELECT estado, count(*) AS total FROM agente_correos WHERE procesado_en > ? GROUP BY estado",
  )
    .bind(ahora - 86_400_000)
    .all()
  const total = (estado) => correos.find((fila) => fila.estado === estado)?.total ?? 0
  const filas = await salidas(env, fecha)
  const sinGuia = filas.filter(({ guia_id }) => !guia_id)
  await enviarCorreo(env, {
    asunto: `${completa || !filas.length ? "Operación" : "Por autorizar: operación"} del ${fechaLegible(fecha)}: ${filas.length} salidas${sinGuia.length ? `, ${sinGuia.length} sin guía` : ""}`,
    clave: `noche-${fecha}`,
    html: [
      `<h2>Operación del ${fechaLegible(fecha)}</h2>`,
      filas.length ? "" : "<p>No hay salidas confirmadas.</p>",
      filas.length && !completa
        ? `<p>Los guías no han recibido nada. <a href="${escaparHtml(env.PANEL)}?operacion=${fecha}"><b>Revisarla y autorizar el envío</b></a></p>`
        : "",
      sinGuia.length ? `<h3>Sin guía asignado</h3>${lista(sinGuia)}` : "",
      ...[...porGuia(filas)].map(([id, suyas]) => {
        const { telefono } = envios.find((envio) => envio.id === id)
        return `<h3>${escaparHtml(suyas[0].guia)}</h3>${telefono ? "" : "<p>Sin número en Epic, no se le envía.</p>"}${lista(suyas)}`
      }),
      `<p>Correos de reserva en las últimas 24 horas: ${total("reservado")} registrados, ${total("revisar")} por revisar, ${total("descartado")} descartados.</p>`,
      fallas.includes("importarCorreos")
        ? "<p><b>No pude leer Gmail.</b> Revisa los correos de reserva a mano hasta reconectarlo.</p>"
        : "",
    ].join(""),
  })
  await env.DB.prepare("UPDATE agente_noches SET avisado_en = ? WHERE fecha = ?").bind(ahora, fecha).run()
}
