import { trabajar } from "./index.js"
import { atender } from "./panel/api.js"

/** Los ajustes del agente, tomados de los que el sistema de Epic ya tiene guardados. */
export const ajustes = (env) => ({
  DB: env.DB,
  AI: env.AI,
  CACHE: env.NEXT_TAG_CACHE_KV,
  ORGANIZACION_ID: "org_epic_ops",
  // El modelo gratuito que ya usa Epic: con el otro, su clave respondió 403.
  MODELO_IA: "z-ai/glm-5.3:free",
  REMITENTES: "epicadventurescr.com",
  HORA_GUIAS: "19:00",
  CORREO_DESDE: env.RESEND_FROM,
  CORREO_DUENO: env.EPIC_BOOKING_APPROVER,
  RESEND_API_KEY: env.RESEND_API_KEY,
  OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
  GMAIL_CLIENT_ID: env.RECEPTION_GMAIL_CLIENT_ID,
  GMAIL_CLIENT_SECRET: env.RECEPTION_GMAIL_CLIENT_SECRET,
  GMAIL_REFRESH_TOKEN: env.RECEPTION_GMAIL_REFRESH_TOKEN,
  // WhatsApp queda fuera: en Epic está en modo de prueba y falta la plantilla aprobada.
})

/** Pone el panel en las páginas de Epic. Si no carga, la sección de siempre vuelve a verse. */
const conPanel = (respuesta) =>
  new HTMLRewriter()
    .on("head", {
      element: (cabeza) =>
        cabeza.append(
          `<link rel="stylesheet" href="/api/agente/panel.css"><script src="/api/agente/panel.js" defer onerror="document.querySelector('link[href=\\'/api/agente/panel.css\\']').remove()"></script>`,
          { html: true },
        ),
    })
    .transform(respuesta)

/** Añade el agente al Worker de Epic: su panel y su turno cada 5 minutos, sin tocar lo demás. */
export const conAgente = (epic, panel) => ({
  ...epic,
  async fetch(peticion, env, ctx) {
    const { pathname } = new URL(peticion.url)
    const tipo = { "/api/agente/panel.css": "css", "/api/agente/panel.js": "javascript" }[pathname]
    if (tipo)
      return new Response(panel[tipo], { headers: { "Content-Type": `text/${tipo}; charset=utf-8`, "Cache-Control": "no-cache" } })
    if (pathname.startsWith("/api/agente/")) return atender(epic, ajustes(env), peticion, env, ctx)
    const respuesta = await epic.fetch(peticion, env, ctx)
    const esPagina = respuesta.headers.get("content-type")?.startsWith("text/html") && !pathname.startsWith("/sign-in")
    return esPagina ? conPanel(respuesta) : respuesta
  },
  async scheduled(evento, env, ctx) {
    const turno = new Date(evento.scheduledTime).getUTCMinutes() % 5 === 0
    const resultados = await Promise.allSettled([
      epic.scheduled(evento, env, ctx),
      turno ? trabajar(ajustes(env)) : null,
    ])
    const falla = resultados.find(({ status }) => status === "rejected")
    if (falla) throw falla.reason
  },
})
