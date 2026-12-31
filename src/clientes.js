import { enviarCorreo } from "./avisos.js"
import { marcarAtendido } from "./espera.js"
import { abrirGmail } from "./gmail.js"
import { escaparHtml } from "./texto.js"

const DIA = 86_400_000
const LETRAS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
/** Para que nadie use el formulario de la página para llenar de correos a otra persona: por cliente a la semana, y entre todos al día. */
const LIMITES = { agente: [3, 20], persona: [12, 80] }

const ASUNTOS = {
  solicitud: { en: "Your Epic Adventures tour request", es: "Tu solicitud de tour con Epic Adventures" },
  reserva: { en: "Your Epic Adventures booking", es: "Tu reserva con Epic Adventures" },
}
const SALUDOS = ["Thank you for your request", "Thank you for your reply", "Gracias por tu solicitud", "Gracias por tu respuesta"]

export const esCorreo = (valor) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(valor ?? "")

const nuevoCodigo = () => [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => LETRAS[byte % LETRAS.length]).join("")

/** Le escribe al cliente una sola vez por correo suyo. Devuelve por qué no se envió, o nada si salió. */
export async function preguntar(env, correo, { texto, es, idioma, tema = "solicitud" }, usuario, ahora) {
  const datos = typeof correo.datos === "string" ? JSON.parse(correo.datos) : correo.datos
  const destino = datos?.correo?.toLowerCase()
  if (!esCorreo(destino)) return "Este cliente no dejó un correo válido."
  const { cliente, hoy } = await env.DB.prepare(
    `SELECT coalesce(sum(destino = ?1), 0) AS cliente, coalesce(sum(enviada_en > ?2), 0) AS hoy FROM agente_preguntas WHERE enviada_en > ?3`,
  )
    .bind(destino, ahora - DIA, ahora - 7 * DIA)
    .first()
  const [porCliente, porDia] = LIMITES[usuario === "agente" ? "agente" : "persona"]
  if (cliente >= porCliente) return `A ${destino} ya se le escribió ${cliente} veces esta semana.`
  if (hoy >= porDia) return "Hoy ya salieron muchos correos. Mañana se puede seguir."
  const gmail = await abrirGmail(env)
  const { emailAddress } = await gmail("/profile")
  const codigo = nuevoCodigo()
  const nueva = await env.DB.prepare(
    `INSERT INTO agente_preguntas (codigo, correo_id, destino, usuario, enviada_en, texto, en_espanol) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (correo_id) DO NOTHING RETURNING codigo`,
  )
    .bind(codigo, correo.id, destino, usuario, ahora, texto, es ?? null)
    .first()
  if (!nueva) return "A este correo ya se le respondió."
  try {
    await enviarCorreo(env, {
      para: destino,
      responderA: emailAddress,
      asunto: `${ASUNTOS[tema][idioma]} [${codigo}]`,
      clave: `pregunta-${codigo}`,
      html: texto.split(/\n{2,}/).map((parrafo) => `<p>${escaparHtml(parrafo).replace(/\n/g, "<br>")}</p>`).join(""),
    })
  } catch (error) {
    await env.DB.prepare("DELETE FROM agente_preguntas WHERE codigo = ?").bind(codigo).run()
    throw error
  }
  const { results } = await env.DB.prepare("SELECT id FROM agente_correos WHERE atendido_en IS NULL AND lower(json_extract(datos, '$.correo')) = ?").bind(destino).all()
  await marcarAtendido(env, results.map(({ id }) => id), usuario, ahora, ahora)
}

export const leerAjuste = (env, clave) => env.DB.prepare("SELECT * FROM agente_ajustes WHERE clave = ?").bind(clave).first()

export const SOLICITUDES = `SELECT c.*, p.enviada_en, p.respondida_en, p.usuario AS escribio, p.en_espanol FROM agente_correos c LEFT JOIN agente_preguntas p ON p.correo_id = c.id
  WHERE c.estado = 'revisar'`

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
      SALUDOS.some((saludo) => linea.includes(saludo)) ||
      (/^\s*(on|el|le|am|il|em)\b.*\d/i.test(linea) && [linea, `${linea} ${lineas[i + 1] ?? ""}`].some((texto) => /:\s*$/.test(texto))),
  )
  return (corte < 0 ? lineas : lineas.slice(0, corte)).join("\n").trim().slice(0, 3000)
}
