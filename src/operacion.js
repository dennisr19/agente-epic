import { enviarCorreo, puedeAvisar } from "./avisos.js"
import { escaparHtml, numeroWhatsApp, simplificar } from "./texto.js"
import { enCostaRica, fechaLegible, sumarDias } from "./tiempo.js"

/** Meta limita el mensaje a 1.024 caracteres; esto deja aire para el texto fijo. */
const LIMITE_TOURS = 800

const whatsappListo = (env) =>
  Boolean(env.WHATSAPP_TOKEN && env.WHATSAPP_NUMERO_ID && env.WHATSAPP_VERSION && env.WHATSAPP_PLANTILLA)

/** "Cesar & Conejo" son dos guías: cada uno se busca por su nombre entre los guías activos. */
function separarEquipo(fila, guias) {
  if (!fila.guia?.includes("&")) return [fila]
  return fila.guia.split("&").map((nombre) => {
    const palabra = simplificar(nombre)
    const iguales = guias.filter(({ name }) => ` ${simplificar(name)} `.includes(` ${palabra} `))
    const guia = iguales.length === 1 ? iguales[0] : { id: `${fila.guia_id}:${palabra}`, name: nombre.trim(), phone: null }
    return { ...fila, guia_id: guia.id, guia: guia.name, telefono: guia.phone }
  })
}

async function salidas(env, fecha) {
  const { results } = await env.DB.prepare(
    `SELECT r.code, r.time, r.people, r.pickup_point, t.name AS tour, h.name AS hotel,
       d.name AS conductor, g.id AS guia_id, g.name AS guia, g.phone AS telefono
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
    `${salida.code}, ${salida.time || "hora por confirmar"}`,
    salida.tour ?? "tour por confirmar",
    `${salida.people} pax`,
    salida.hotel && `hotel ${salida.hotel}`,
    salida.pickup_point && `recogida ${salida.pickup_point}`,
    salida.conductor && `conductor ${salida.conductor}`,
  ]
    .filter(Boolean)
    .join(", ")
    .replace(/\s+/g, " ")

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

/** A la hora autorizada, una vez por noche, prepara la operación de mañana. */
export async function prepararNoche(env, ahora) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(env.HORA_GUIAS ?? "")) return
  // Sin forma de avisar ni de enviar, la noche quedaría marcada como hecha sin que nadie se entere.
  if (!puedeAvisar(env)) return
  const { fecha: hoy, hora } = enCostaRica(ahora)
  if (hora < env.HORA_GUIAS) return
  const fecha = sumarDias(hoy, 1)
  if (await env.DB.prepare("SELECT 1 FROM agente_noches WHERE fecha = ?").bind(fecha).first()) return
  const estado = whatsappListo(env) ? "pendiente" : "manual"
  const envios = [...porGuia(await salidas(env, fecha))].flatMap(([guia, filas]) => {
    const telefono = numeroWhatsApp(filas[0].telefono)
    if (!telefono) return []
    return repartir(filas).map((texto, indice) => {
      const valores = [filas[0].guia, fechaLegible(fecha), texto]
      const mensaje = `Hola ${valores[0]}. Esta es tu operación de Epic Adventures para el ${valores[1]}: ${texto}. Por favor, confirma que la recibiste.`
      return env.DB.prepare(
        `INSERT INTO agente_envios (id, fecha, guia_id, telefono, texto, valores, estado, creado_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      ).bind(`${fecha}:${guia}:${indice}`, fecha, guia, telefono, mensaje, JSON.stringify(valores), estado, ahora)
    })
  })
  await env.DB.batch([
    env.DB.prepare("INSERT INTO agente_noches (fecha, creado_en) VALUES (?, ?)").bind(fecha, ahora),
    ...envios,
  ])
}

/** Envía por la plantilla aprobada. Lo que falle pasa a envío manual: nunca se reintenta solo. */
export async function enviarGuias(env) {
  if (!whatsappListo(env)) return
  const { results } = await env.DB.prepare(
    "SELECT * FROM agente_envios WHERE estado = 'pendiente' ORDER BY creado_en LIMIT 15",
  ).all()
  for (const envio of results) {
    const marcar = (estado) =>
      env.DB.prepare("UPDATE agente_envios SET estado = ? WHERE id = ?").bind(estado, envio.id).run()
    await marcar("enviando")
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

function bloqueGuia(filas, envios) {
  const faltan = envios.filter(({ estado }) => estado !== "enviado")
  const situacion = !envios.length
    ? "<b>Sin enviar:</b> no tiene un teléfono válido en Configuración."
    : faltan.length
      ? `<b>Falta enviarlo:</b> ${faltan
          .map(({ telefono, texto }) => `<a href="https://wa.me/${telefono}?text=${encodeURIComponent(texto)}">abrir WhatsApp con el mensaje</a>`)
          .join(" · ")}`
      : "Enviado por WhatsApp."
  return `<h3>${escaparHtml(filas[0].guia)}</h3><p>${situacion}</p>${lista(filas)}`
}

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
  const { results: envios } = await env.DB.prepare("SELECT * FROM agente_envios WHERE fecha = ?").bind(fecha).all()
  // Se espera a que salgan todos para que el correo diga qué pasó de verdad.
  if (envios.some(({ estado }) => estado === "pendiente")) return
  const { results: correos } = await env.DB.prepare(
    "SELECT estado, count(*) AS total FROM agente_correos WHERE procesado_en > ? GROUP BY estado",
  )
    .bind(ahora - 86_400_000)
    .all()
  const total = (estado) => correos.find((fila) => fila.estado === estado)?.total ?? 0
  const filas = await salidas(env, fecha)
  const sinGuia = filas.filter(({ guia_id }) => !guia_id)
  await enviarCorreo(env, {
    asunto: `Operación del ${fechaLegible(fecha)}: ${filas.length} salidas${sinGuia.length ? `, ${sinGuia.length} sin guía` : ""}`,
    clave: `noche-${fecha}`,
    html: [
      `<h2>Operación del ${fechaLegible(fecha)}</h2>`,
      filas.length ? "" : "<p>No hay salidas confirmadas.</p>",
      sinGuia.length ? `<h3>Sin guía asignado</h3>${lista(sinGuia)}` : "",
      ...[...porGuia(filas)].map(([guia, suyas]) => bloqueGuia(suyas, envios.filter(({ guia_id }) => guia_id === guia))),
      `<p>Correos de reserva en las últimas 24 horas: ${total("reservado")} registrados, ${total("revisar")} por revisar, ${total("descartado")} descartados.</p>`,
      fallas.includes("importarCorreos")
        ? "<p><b>No pude leer Gmail.</b> Revisa los correos de reserva a mano hasta reconectarlo.</p>"
        : "",
    ].join(""),
  })
  await env.DB.prepare("UPDATE agente_noches SET avisado_en = ? WHERE fecha = ?").bind(ahora, fecha).run()
}
