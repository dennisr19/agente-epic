// Se añade al Worker de la página epicadventurescr.com, delante de su código publicado.
// El formulario pide la hora y las personas para que el agente pueda registrar la reserva solo.

/** Corre en el navegador. React ya montó el formulario cuando se agregan los campos. */
function completarFormulario() {
  const es = document.documentElement.lang.startsWith("es")
  const obligatorio = (campo) => {
    if (campo.required) return
    campo.required = true
    const titulo = campo.closest("label")?.querySelector("span")
    if (titulo && !titulo.textContent.includes("*")) titulo.textContent += " *"
  }
  const agregar = () => {
    const form = document.querySelector('form[action="/api/reserve"]')
    if (!form || form.closest("astro-island[ssr]")) return
    const fecha = form.elements.namedItem("date")
    const personas = form.elements.namedItem("passengers")
    if (!fecha || !personas) return
    obligatorio(personas)
    if (form.elements.namedItem("time")) return
    const etiqueta = document.createElement("label")
    const titulo = document.createElement("span")
    titulo.className = fecha.closest("label").querySelector("span").className
    titulo.textContent = es ? "Hora preferida *" : "Preferred time *"
    const hora = document.createElement("select")
    hora.name = "time"
    hora.required = true
    hora.className = fecha.className
    hora.add(new Option(es ? "Elige una hora…" : "Choose a time…", ""))
    for (let minutos = 5 * 60; minutos <= 18 * 60; minutos += 30) {
      const h = Math.floor(minutos / 60)
      const m = String(minutos % 60).padStart(2, "0")
      hora.add(new Option(`${h % 12 || 12}:${m} ${h < 12 ? "AM" : "PM"}`, `${String(h).padStart(2, "0")}:${m}`))
    }
    etiqueta.append(titulo, hora)
    fecha.closest("label").after(etiqueta)
  }
  agregar()
  new MutationObserver(agregar).observe(document.body, { childList: true, subtree: true, attributeFilter: ["ssr"] })
}

/** Lo que el Worker de la página escribe en la fila "Time" del correo. */
export const horaDe = (form) => {
  const hora = String(form.get("time") ?? "")
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(hora) ? hora : ""
}

export const conHora = (pagina) => ({
  ...pagina,
  async fetch(request, env, ctx) {
    if (request.method !== "GET") return pagina.fetch(request, env, ctx)
    // Sin esto, quien ya visitó la página recibiría la copia guardada sin los campos.
    const pedido = new Request(request)
    if (request.headers.get("Accept")?.includes("text/html")) {
      pedido.headers.delete("If-None-Match")
      pedido.headers.delete("If-Modified-Since")
    }
    const respuesta = await pagina.fetch(pedido, env, ctx)
    if (respuesta.status !== 200 || !respuesta.headers.get("Content-Type")?.includes("text/html")) return respuesta
    const html = new HTMLRewriter()
      .on("body", {
        element: (cuerpo) =>
          cuerpo.append(`<script>(${completarFormulario})()</script>`, { html: true }),
      })
      .transform(respuesta)
    const nueva = new Response(html.body, html)
    nueva.headers.delete("ETag")
    return nueva
  },
})
