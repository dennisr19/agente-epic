import { archivoDeLaApp, ENCABEZADO } from "./aplicacion.js"
import { atenderHotel } from "./hoteles.js"
import { atenderEnlaceMapa, atenderGuia } from "./mapa.js"
import { trabajar } from "./index.js"
import { anotarAutor, atender } from "./panel/api.js"

/** WhatsApp se usa solo con la línea oficial conectada: ni en modo de prueba ni con el número de prueba de Meta. */
const whatsapp = (env) =>
  env.RECEPTION_WHATSAPP_MODE === "live" && env.RECEPTION_WHATSAPP_PHONE_ID !== "1414005261806198"
    ? {
        WHATSAPP_TOKEN: env.RECEPTION_WHATSAPP_TOKEN,
        WHATSAPP_NUMERO_ID: env.RECEPTION_WHATSAPP_PHONE_ID,
        WHATSAPP_VERSION: env.RECEPTION_META_GRAPH_VERSION,
        WHATSAPP_PLANTILLA: "operacion_guia",
      }
    : {}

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
  PANEL: "https://sistemaepiccr.com/asistente",
  ...whatsapp(env),
})

const PANEL = `<link rel="stylesheet" href="/api/agente/panel.css"><script src="/api/agente/panel.js" defer onerror="document.querySelector('link[href=\\'/api/agente/panel.css\\']').remove()"></script><script src="/api/agente/reloj.js" defer></script>`

/** Pone el panel en las páginas de Epic. Si no carga, la sección de siempre vuelve a verse. Antes de iniciar sesión solo va lo de instalar la app. */
const conPanel = (respuesta, dentro) =>
  new HTMLRewriter()
    .on("head", {
      element: (cabeza) =>
        cabeza.append(
          `${ENCABEZADO}${dentro ? PANEL : ""}`,
          { html: true },
        ),
    })
    .transform(respuesta)

/** Epic sin el agente. Lo publicado desde la computadora ya lo trae dentro: se toma el Epic original para no ponerlo dos veces. */
const ORIGINAL = Symbol.for("epic.sin-agente")
export const sinAgente = (epic) => (globalThis[ORIGINAL] ??= epic)

/** Añade el agente al Worker de Epic: su panel y su turno cada 5 minutos, sin tocar lo demás. */
export const conAgente = (epic, panel) => ({
  ...epic,
  async fetch(peticion, env, ctx) {
    const { pathname, searchParams } = new URL(peticion.url)
    const tipo = { "/api/agente/panel.css": "css", "/api/agente/panel.js": "javascript", "/api/agente/reloj.js": "reloj" }[pathname]
    if (tipo)
      return new Response(panel[tipo], { headers: { "Content-Type": `text/${tipo === "css" ? "css" : "javascript"}; charset=utf-8`, "Cache-Control": "no-cache" } })
    const archivo = peticion.method === "GET" && (await archivoDeLaApp(pathname, searchParams.get("a")))
    if (archivo) return archivo
    const [, cual] = /^\/(h\/[^/]+|guia|mapa)\/\w+$/.exec(pathname) ?? []
    if (cual)
      return new Response(panel[cual] ?? panel.hotel, {
        headers: {
          "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "Referrer-Policy": cual === "mapa" ? "strict-origin" : "same-origin",
          "X-Frame-Options": cual === "mapa" ? "SAMEORIGIN" : "DENY", "X-Robots-Tag": "noindex",
        },
      })
    if (pathname.startsWith("/api/mapa/")) return atenderEnlaceMapa(ajustes(env), peticion)
    if (pathname.startsWith("/api/guia/")) return atenderGuia(ajustes(env), peticion)
    if (pathname.startsWith("/api/hotel/")) {
      // Epic prepara su caché al atender algo suyo; sin eso, la reserva nueva no se vería en sus páginas.
      if (peticion.method === "POST") await (await epic.fetch(new Request(new URL("/api/auth/get-session", peticion.url)), env, ctx)).arrayBuffer()
      return atenderHotel(ajustes(env), peticion)
    }
    if (pathname.startsWith("/api/agente/")) return atender(epic, ajustes(env), peticion, env, ctx)
    // El cuerpo lo lee Epic; para saber quién es, basta con la cookie.
    const formulario = peticion.method === "POST" && pathname === "/reservas/nueva" && { desde: Date.now(), copia: new Request(peticion.url, { headers: { cookie: peticion.headers.get("cookie") ?? "" } }) }
    const respuesta = await epic.fetch(peticion, env, ctx)
    if (formulario) ctx.waitUntil(anotarAutor(epic, ajustes(env), formulario.copia, env, ctx, formulario.desde))
    const esPagina = respuesta.headers.get("content-type")?.startsWith("text/html")
    return esPagina ? conPanel(respuesta, !pathname.startsWith("/sign-in")) : respuesta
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
