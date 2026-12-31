import { dibujarIcono } from "./icono.js"

/** Lo que el teléfono necesita para tratar a Epic como una app: nombre, ícono y quién muestra los avisos. */
const MANIFIESTO = JSON.stringify({
  id: "/", name: "Epic Adventures", short_name: "Epic", lang: "es", start_url: "/asistente", scope: "/", display: "standalone",
  background_color: "#0c0a09", theme_color: "#0c0a09",
  icons: [192, 512].map((lado) => ({ src: `/api/agente/icono-${lado}.png`, sizes: `${lado}x${lado}`, type: "image/png", purpose: "any" })),
})

/** Solo muestra avisos y los abre. No guarda ni intercepta las páginas de Epic. */
const AVISADOR = `
addEventListener("install", () => skipWaiting())
addEventListener("activate", (evento) => evento.waitUntil(clients.claim()))
const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms))
addEventListener("push", (evento) => {
  const { titulo, texto, url, etiqueta, toques = 1 } = evento.data?.json() ?? { titulo: "Epic Adventures", url: "/asistente" }
  const mostrar = () => registration.showNotification(titulo, { body: texto, tag: etiqueta, renotify: Boolean(etiqueta), icon: "/api/agente/icono-192.png", data: url })
  const iguales = async () => (await registration.getNotifications()).filter((previo) => etiqueta && previo.tag === etiqueta)
  evento.waitUntil((async () => {
    await mostrar()
    await navigator.setAppBadge?.().catch(() => {})
    if (toques < 2) return
    // Para volver a sonar se quita el aviso y se pone otra vez. Si el teléfono no lo quita, o la persona ya lo abrió, no se repite.
    let sonaron = 1, quedan = null
    try {
      for (; sonaron < toques; sonaron++) {
        await esperar(3000)
        const previos = await iguales()
        if (!previos.length) break
        for (const previo of previos) previo.close()
        await esperar(500)
        quedan = (await iguales()).length
        if (quedan) break
        await mostrar()
      }
    } catch {}
    // La recepción de un hotel no tiene sesión de Epic: su aparato no informa.
    if (new URL(registration.scope).pathname === "/") await fetch("/api/agente/avisos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sono: { sonaron, quedan } }) }).catch(() => {})
  })())
})
addEventListener("notificationclick", (evento) => {
  evento.notification.close()
  const url = new URL(evento.notification.data ?? "/asistente", location.origin).href
  evento.waitUntil((async () => {
    const [abierta] = await clients.matchAll({ type: "window" })
    try {
      await (await abierta.focus()).navigate(url)
    } catch {
      await clients.openWindow(url)
    }
  })())
})`

export const ENCABEZADO =
  `<link rel="manifest" href="/api/agente/epic.webmanifest"><link rel="apple-touch-icon" href="/api/agente/icono-180.png"><meta name="apple-mobile-web-app-title" content="Epic">`

/** Son públicos: el teléfono los pide sin la sesión de la persona. */
export async function archivoDeLaApp(ruta, aparato = null) {
  if (ruta === "/api/agente/epic.webmanifest") return new Response(MANIFIESTO, { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-cache" } })
  // El ícono abre su propio enlace. En el general lleva el código del aparato, porque la app del iPhone no comparte lo guardado en Safari.
  const [, hotel] = /^\/api\/agente\/(h\/[^/]+\/\w+)\.webmanifest$/.exec(ruta) ?? []
  if (hotel) return new Response(JSON.stringify({ ...JSON.parse(MANIFIESTO), id: `/${hotel}`, name: "Epic Tours", short_name: "Epic Tours", start_url: `/${hotel}${/^[a-f0-9-]{36}$/.test(aparato ?? "") ? `?a=${aparato}` : ""}`, scope: "/h/" }), { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-cache" } })
  if (ruta === "/api/agente/avisos.js")
    return new Response(AVISADOR, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", "Service-Worker-Allowed": "/" } })
  const lado = Number(/^\/api\/agente\/icono-(180|192|512)\.png$/.exec(ruta)?.[1])
  return lado ? new Response(await dibujarIcono(lado), { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=604800" } }) : null
}
