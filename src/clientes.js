import { enviarCorreo } from "./avisos.js"
import { abrirGmail } from "./gmail.js"
import { escaparHtml } from "./texto.js"
import { enCostaRica } from "./tiempo.js"

const DIA = 86_400_000
const LETRAS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
/** Para que nadie use el formulario de la página para llenar de correos a otra persona. */
const POR_CLIENTE = 3
const POR_DIA = 20

const ASUNTOS = { en: "Your Epic Adventures tour request", es: "Tu solicitud de tour con Epic Adventures" }
const SALUDO = { en: "Thank you for your tour request", es: "Gracias por tu solicitud" }

const esCorreo = (valor) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(valor ?? "")

/** Los datos que el cliente puede completar por correo, o `null` si esta solicitud necesita a una persona. */
export function porPreguntar({ estado, motivo, datos: crudos }, ahora) {
  const datos = JSON.parse(crudos ?? "null")
  if (estado !== "revisar" || !motivo?.startsWith("Falta:") || motivo.includes("en el catálogo") || !esCorreo(datos?.correo)) return null
  if (datos.fecha && datos.fecha <= enCostaRica(ahora).fecha) return null
  const faltan = ["hora", "fecha", "personas"].filter((campo) => !datos[campo])
  if (!datos.tours.length) faltan.push("tour")
  return faltan.length && datos.cliente ? faltan : null
}

/** Las horas a las que ese tour sale de verdad, sin repetir las que están a pocos minutos. */
async function horasDe(env, tour) {
  const { results } = await env.DB.prepare(
    `SELECT time, count(*) AS veces FROM reservations WHERE organization_id = ? AND tour_id = ? AND status <> 'cancelled'
     AND time IS NOT NULL GROUP BY time HAVING veces >= 3 ORDER BY veces DESC`,
  )
    .bind(env.ORGANIZACION_ID, tour.id)
    .all()
  const minutos = (hora) => Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5))
  const elegidas = []
  for (const { time, veces } of results) {
    // En Epic hay tours nocturnos guardados de madrugada: esas horas no se le ofrecen a un cliente.
    if (time < (/noct/i.test(tour.name) ? "16:00" : "05:00") || veces < results[0].veces / 10) continue
    if (elegidas.length < 3 && elegidas.every((otra) => Math.abs(minutos(otra) - minutos(time)) >= 30)) elegidas.push(time)
  }
  return elegidas.sort()
}

const hora12 = (hora) => `${Number(hora.slice(0, 2)) % 12 || 12}:${hora.slice(3)} ${hora < "12:00" ? "AM" : "PM"}`

/** El correo para el cliente. Solo lleva datos comprobados: lo escrito en el formulario no se repite tal cual. */
export async function redactar(env, correo, faltan, tour) {
  const datos = JSON.parse(correo.datos)
  const idioma = /spanish site|sitio en espa/i.test(correo.cuerpo) ? "es" : "en"
  const nombre = /^[\p{L}'’-]{2,30}(?=\s|$)/u.exec(datos.cliente)?.[0]
  const fecha = datos.fecha && new Date(`${datos.fecha}T12:00:00Z`).toLocaleDateString(idioma === "es" ? "es-CR" : "en-US", { dateStyle: "long", timeZone: "UTC" })
  const horas = faltan.includes("hora") && tour ? (await horasDe(env, tour)).map(hora12) : []
  const opciones = horas.length > 1 ? `${horas.slice(0, -1).join(", ")} ${idioma === "es" ? "o" : "or"} ${horas.at(-1)}` : horas[0]
  const textos = {
    en: {
      hola: `Hello${nombre ? ` ${nombre}` : ""},`,
      resumen: [fecha, datos.personas && `${datos.personas} ${datos.personas === 1 ? "person" : "people"}`],
      pide: "To check availability we just need to know:",
      hora: `What time would you like to start?${opciones ? ` This tour usually starts at ${opciones}.` : ""}`,
      fecha: "What day would you like to go?", personas: "How many people are coming?", tour: "Which tour would you like?",
      fin: "Just reply to this email and our team will get back to you.",
    },
    es: {
      hola: `Hola${nombre ? ` ${nombre}` : ""},`,
      resumen: [fecha, datos.personas && `${datos.personas} ${datos.personas === 1 ? "persona" : "personas"}`],
      pide: "Para revisar la disponibilidad solo nos falta saber:",
      hora: `¿A qué hora te gustaría empezar?${opciones ? ` Este tour suele salir a las ${opciones}.` : ""}`,
      fecha: "¿Qué día te gustaría ir?", personas: "¿Cuántas personas van?", tour: "¿Qué tour te gustaría hacer?",
      fin: "Responde a este correo y nuestro equipo te escribe.",
    },
  }[idioma]
  const resumen = textos.resumen.filter(Boolean).join(", ")
  return {
    idioma,
    texto: [
      textos.hola,
      `${SALUDO[idioma]}${resumen ? ` (${resumen})` : ""}.`,
      [textos.pide, ...faltan.map((campo) => `- ${textos[campo]}`)].join("\n"),
      textos.fin,
      "Epic Adventures",
    ].join("\n\n"),
  }
}

const nuevoCodigo = () => [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => LETRAS[byte % LETRAS.length]).join("")

/** Envía la pregunta una sola vez por solicitud. Devuelve por qué no se envió, o nada si salió. */
export async function preguntar(env, correo, texto, idioma, usuario, ahora) {
  const destino = JSON.parse(correo.datos).correo.toLowerCase()
  const { cliente, hoy } = await env.DB.prepare(
    `SELECT coalesce(sum(destino = ?1), 0) AS cliente, coalesce(sum(enviada_en > ?2), 0) AS hoy FROM agente_preguntas WHERE enviada_en > ?3`,
  )
    .bind(destino, ahora - DIA, ahora - 7 * DIA)
    .first()
  if (cliente >= POR_CLIENTE) return `A ${destino} ya se le escribió ${cliente} veces esta semana.`
  if (hoy >= POR_DIA) return "Hoy ya salieron muchas preguntas. Mañana se puede seguir."
  const gmail = await abrirGmail(env)
  const { emailAddress } = await gmail("/profile")
  const codigo = nuevoCodigo()
  const nueva = await env.DB.prepare(
    `INSERT INTO agente_preguntas (codigo, correo_id, destino, usuario, enviada_en) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (correo_id) DO NOTHING RETURNING codigo`,
  )
    .bind(codigo, correo.id, destino, usuario, ahora)
    .first()
  if (!nueva) return "A este cliente ya se le preguntó."
  try {
    await enviarCorreo(env, {
      para: destino,
      responderA: emailAddress,
      asunto: `${ASUNTOS[idioma]} [${codigo}]`,
      clave: `pregunta-${codigo}`,
      html: texto.split(/\n{2,}/).map((parrafo) => `<p>${escaparHtml(parrafo).replace(/\n/g, "<br>")}</p>`).join(""),
    })
  } catch (error) {
    await env.DB.prepare("DELETE FROM agente_preguntas WHERE codigo = ?").bind(codigo).run()
    throw error
  }
  await env.DB.prepare("UPDATE agente_correos SET atendido_en = ?, atendido_por = ? WHERE atendido_en IS NULL AND lower(json_extract(datos, '$.correo')) = ?").bind(ahora, usuario, destino).run()
}

export const leerAjuste = (env, clave) => env.DB.prepare("SELECT * FROM agente_ajustes WHERE clave = ?").bind(clave).first()

export const SOLICITUDES = `SELECT c.*, p.enviada_en, p.respondida_en FROM agente_correos c LEFT JOIN agente_preguntas p ON p.correo_id = c.id
  WHERE c.estado = 'revisar'`

/** Con el permiso del dueño, le pregunta sola al cliente. Solo a solicitudes que llegaron después del permiso. */
export async function preguntarSolo(env, ahora) {
  const permiso = await leerAjuste(env, "preguntar_solo")
  if (permiso?.valor !== "si") return
  const { results } = await env.DB.prepare(`${SOLICITUDES} AND p.codigo IS NULL AND c.avisado_en IS NULL AND c.recibido_en > ? LIMIT 3`)
    .bind(permiso.cambiado_en)
    .all()
  for (const correo of results) {
    const faltan = porPreguntar(correo, ahora)
    if (!faltan) continue
    const gmail = await abrirGmail(env)
    // Si alguien del equipo ya le escribió, el agente no se mete.
    const { messages } = await gmail(`/messages?${new URLSearchParams({ q: `to:${JSON.parse(correo.datos).correo} after:${Math.floor(correo.recibido_en / 1000)}`, maxResults: "1" })}`)
    if (messages?.length) continue
    const { texto, idioma } = await redactar(env, correo, faltan, await tourDe(env, correo))
    await preguntar(env, correo, texto, idioma, "agente", ahora)
  }
}

/** El tour del catálogo que se reconoció al leer la solicitud. */
export const tourDe = async (env, correo) => {
  const id = JSON.parse(correo.datos ?? "null")?.tour_id
  return id ? env.DB.prepare("SELECT id, name FROM tours WHERE id = ?").bind(id).first() : null
}

/** La solicitud a la que responde este correo, por el código del asunto. */
export async function solicitudDe(env, correo) {
  const codigo = /\[([A-Z2-9]{8})\]/.exec(correo.asunto)?.[1]
  if (!codigo) return null
  return env.DB.prepare("SELECT c.*, p.codigo, p.destino FROM agente_preguntas p JOIN agente_correos c ON c.id = p.correo_id WHERE p.codigo = ?")
    .bind(codigo)
    .first()
}

/** Lo que escribió el cliente, sin la conversación citada debajo: ahí hay horas que él no pidió. */
export function loNuevo(cuerpo) {
  const lineas = cuerpo.split("\n")
  const corte = lineas.findIndex(
    (linea, i) =>
      /^\s*(>|-{3,}|_{5,}|(from|de|von|da)\s?:)/i.test(linea) ||
      /epic adventures|epicadventurescr\.com/i.test(linea) ||
      Object.values(SALUDO).some((saludo) => linea.includes(saludo)) ||
      (/^\s*(on|el|le|am|il|em)\b.*\d/i.test(linea) && [linea, `${linea} ${lineas[i + 1] ?? ""}`].some((texto) => /:\s*$/.test(texto))),
  )
  return (corte < 0 ? lineas : lineas.slice(0, corte)).join("\n").trim().slice(0, 3000)
}
