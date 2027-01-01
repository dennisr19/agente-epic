import { textoDeHtml } from "./texto.js"

const SEMANA = 7 * 24 * 60 * 60

function parte(nodo, tipo) {
  if (!nodo) return ""
  if (nodo.mimeType === tipo && nodo.body?.data) {
    const binario = atob(nodo.body.data.replace(/-/g, "+").replace(/_/g, "/"))
    return new TextDecoder().decode(Uint8Array.from(binario, (letra) => letra.charCodeAt(0)))
  }
  if (!nodo.mimeType?.startsWith("multipart/")) return ""
  return (nodo.parts ?? []).map((hija) => parte(hija, tipo)).filter(Boolean).join("\n")
}

/** Un lector de la cuenta de Gmail. El permiso es solo de lectura. */
export async function abrirGmail(env) {
  const respuesta = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: env.GMAIL_REFRESH_TOKEN,
      client_id: env.GMAIL_CLIENT_ID,
      client_secret: env.GMAIL_CLIENT_SECRET,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!respuesta.ok) throw new Error(`Google no renovó el acceso a Gmail: HTTP ${respuesta.status}`)
  const { access_token: token } = await respuesta.json()
  return async (ruta) => {
    const datos = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me${ruta}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    })
    if (!datos.ok) throw new Error(`Gmail HTTP ${datos.status}`)
    return datos.json()
  }
}

/** Guarda lo que escriben los clientes: las solicitudes de la página, sus respuestas y lo que mandan directo. Solo lee Gmail, nunca lo modifica. */
export async function importarCorreos(env, ahora) {
  if (!env.GMAIL_REFRESH_TOKEN || !env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET) return
  const gmail = await abrirGmail(env)
  const { results: clientes } = await env.DB.prepare(
    `SELECT DISTINCT lower(json_extract(datos, '$.correo')) AS correo FROM agente_correos WHERE estado <> 'descartado' AND recibido_en > ? ORDER BY recibido_en DESC LIMIT 40`,
  )
    .bind(ahora - 30 * 86_400_000)
    .all()
  const conocidos = clientes.map(({ correo }) => correo).filter((correo) => /^[\w.+'-]+@[\w.-]+$/.test(correo ?? ""))
  const [dominio] = (env.REMITENTES ?? "").split(",").map((valor) => valor.trim().replace(/^.*@/, ""))
  const segundos = Math.floor(ahora / 1000)
  const consultas = [
    `{subject:"new reservation" subject:"epic adventures tour request" subject:"solicitud de tour con epic adventures"} after:${segundos - SEMANA}`,
    // Lo que escriban los clientes que ya pidieron algo, con cualquier asunto.
    conocidos.length && `{${conocidos.map((correo) => `from:${correo}`).join(" ")}} after:${segundos - SEMANA}`,
    // Quien le escribe directo a Epic pidiendo un tour, sin pasar por la página.
    dominio && `to:${dominio} -from:${dominio} -category:promotions -category:social -category:forums {tour tours reserva reservar booking book kayak rainmaker "manuel antonio"} after:${segundos - SEMANA}`,
    // Lo que avisa la página de pago.
    dominio && `from:${dominio} subject:"payment received" after:${segundos - SEMANA}`,
  ].filter(Boolean)
  const messages = []
  for (const q of consultas) messages.push(...((await gmail(`/messages?${new URLSearchParams({ q: `${q} -in:sent -in:drafts`, maxResults: "100" })}`)).messages ?? []))
  if (!messages.length) return
  const guardados = await env.DB.prepare(
    "SELECT id FROM agente_correos WHERE id IN (SELECT value FROM json_each(?))",
  )
    .bind(JSON.stringify(messages.map(({ id }) => id)))
    .all()
  const vistos = new Set(guardados.results.map(({ id }) => id))
  for (const id of [...new Set(messages.map(({ id }) => id))].filter((uno) => !vistos.has(uno)).slice(0, 8)) {
    const correo = await gmail(`/messages/${encodeURIComponent(id)}?format=full`)
    const cabecera = (nombre) =>
      correo.payload?.headers?.find(({ name }) => name.toLowerCase() === nombre)?.value ?? ""
    const de = cabecera("from").toLowerCase()
    const falso = /\bdmarc=fail\b/i.test(cabecera("authentication-results"))
    const cuerpo =
      textoDeHtml(parte(correo.payload, "text/html")) ||
      parte(correo.payload, "text/plain").trim() ||
      correo.snippet ||
      ""
    await env.DB.prepare(
      `INSERT INTO agente_correos (id, remitente, asunto, cuerpo, recibido_en)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    )
      .bind(
        id,
        falso ? "" : (/<([^<>]+)>\s*$/.exec(de)?.[1] ?? de.trim()),
        cabecera("subject").slice(0, 300),
        cuerpo.slice(0, 12_000),
        Number(correo.internalDate) || ahora,
      )
      .run()
  }
}
