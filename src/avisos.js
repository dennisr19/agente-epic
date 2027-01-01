import { SOLICITUDES } from "./clientes.js"
import { escaparHtml } from "./texto.js"
import { enDoce } from "./tiempo.js"

export async function enviarCorreo(env, { asunto, html, clave, para = env.CORREO_DUENO, responderA }) {
  // Al cliente se le escribe con la hora en su idioma; al equipo, siempre con a. m. o p. m.
  const leer = para === env.CORREO_DUENO ? enDoce : (texto) => texto
  const respuesta = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      // Un reintento con la misma clave no manda el correo dos veces.
      "Idempotency-Key": clave,
    },
    body: JSON.stringify({ from: env.CORREO_DESDE, to: para, reply_to: responderA, subject: leer(asunto), html: leer(html) }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!respuesta.ok) throw new Error(`Resend HTTP ${respuesta.status}`)
}

export const puedeAvisar = (env) => Boolean(env.RESEND_API_KEY && env.CORREO_DUENO)

/** Un correo por solicitud que el agente no pudo registrar, con lo que alcanzó a leer. */
export async function avisarPendientes(env, ahora) {
  if (!puedeAvisar(env)) return
  const { results } = await env.DB.prepare(
    `${SOLICITUDES} AND c.avisado_en IS NULL LIMIT 5`,
  ).all()
  for (const correo of results) {
    const datos = JSON.parse(correo.datos ?? "null") ?? {}
    const filas = [
      ["Cliente", datos.cliente],
      ["Tour", datos.tours?.join(", ")],
      ["Fecha", datos.fecha],
      ["Hora", datos.hora],
      ["Personas", datos.personas],
      ["Teléfono", datos.telefono],
      ["Correo", datos.correo],
      ["Hotel", datos.hotel],
      ["Notas", datos.notas],
    ].filter(([, valor]) => valor)
    await enviarCorreo(env, {
      asunto: `Reserva por revisar: ${datos.cliente ?? correo.asunto}`,
      clave: `revisar-${correo.id}`,
      html: [
        `<p>El agente no la registró. ${escaparHtml(correo.motivo)}</p>`,
        `<ul>${filas.map(([nombre, valor]) => `<li><b>${nombre}:</b> ${escaparHtml(valor)}</li>`).join("")}</ul>`,
        correo.enviada_en
          ? "<p>Ya se le escribió al cliente. Si confirma con todo claro, la reserva se crea sola.</p>"
          : datos.correo
            ? `<p><a href="${escaparHtml(env.PANEL)}?control=${encodeURIComponent(correo.id)}"><b>Ver la respuesta lista y enviarla desde Epic</b></a></p>`
            : "",
        `<p><a href="https://mail.google.com/mail/#all/${encodeURIComponent(correo.id)}">Abrir el correo original</a></p>`,
      ].join(""),
    })
    await env.DB.prepare("UPDATE agente_correos SET avisado_en = ? WHERE id = ?").bind(ahora, correo.id).run()
  }
}
