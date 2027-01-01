// La hora en Epic y en los enlaces de los hoteles: se escoge girando ruedas y se lee con a. m. o p. m. Por dentro sigue siendo HH:MM.
;(() => {
  const MINUTOS = Array.from({ length: 12 }, (_, n) => String(n * 5).padStart(2, "0"))
  const HORAS = ["12", ...Array.from({ length: 11 }, (_, n) => String(n + 1))]
  const TURNOS = ["a. m.", "p. m."]
  const VUELTAS = 7, TECLEO = 900
  const quieto = matchMedia("(prefers-reduced-motion: reduce)")

  const nodo = (etiqueta, clase, texto = "", atributos = {}) => {
    const nuevo = Object.assign(document.createElement(etiqueta), { className: clase, textContent: texto })
    for (const [nombre, valor] of Object.entries(atributos)) nuevo.setAttribute(nombre, valor)
    return nuevo
  }
  // Espacios que no parten la línea.
  const FIJO = String.fromCharCode(160)
  const hora12 = (hora) => [`${hora.slice(0, 2) % 12 || 12}:${hora.slice(3, 5)}`, hora < "12" ? "a." : "p.", "m."].join(FIJO)

  // -------------------------------------------------------------- Ruedas

  /** Una columna que gira. `da` dice si es infinita. Avisa con `alGirar` cada vez que cambia lo que quedó en el centro. */
  function rueda(nombre, valores, da, alGirar) {
    const vueltas = da ? VUELTAS : 1, medio = Math.floor(vueltas / 2) * valores.length
    const caja = nodo("div", "reloj-rueda", "", { role: "spinbutton", tabindex: "0", "aria-label": nombre, "aria-valuemin": 0, "aria-valuemax": valores.length - 1 })
    const filas = Array.from({ length: vueltas * valores.length }, (_, n) => nodo("span", "", valores[n % valores.length], { "aria-hidden": "true" }))
    caja.append(...filas)
    let alto = 1, meta = medio, visto = -1, pintando = 0, descanso = 0, pedida = 0, tecleado = "", ultimaTecla = 0

    const cual = () => Math.min(filas.length - 1, Math.max(0, Math.round(caja.scrollTop / alto)))
    const indice = () => cual() % valores.length
    function pintar() {
      pintando = 0
      const donde = caja.scrollTop / alto
      for (let n = Math.max(0, Math.floor(donde) - 4); n < Math.min(filas.length, donde + 5); n++) {
        const lejos = n - donde
        filas[n].style.transform = `perspective(520px) rotateX(${(-lejos * 21).toFixed(1)}deg) scale(${(1 - Math.min(Math.abs(lejos), 3) * 0.07).toFixed(3)})`
        filas[n].style.opacity = Math.max(0.12, 1 - Math.abs(lejos) * 0.34).toFixed(2)
      }
      const ahora = indice()
      if (ahora === visto) return
      visto = ahora
      caja.setAttribute("aria-valuenow", ahora)
      caja.setAttribute("aria-valuetext", valores[ahora])
      alGirar()
    }
    const saltar = (n) => { meta = n; caja.scrollTo({ top: n * alto, behavior: "instant" }); pintar() }
    const ir = (n) => {
      meta = Math.min(filas.length - 1, Math.max(0, n))
      pedida = performance.now()
      caja.scrollTo({ top: meta * alto, behavior: quieto.matches ? "instant" : "smooth" })
    }
    /** Ya detenida, vuelve a la vuelta del medio: así nunca se acaba. */
    const descansar = () => {
      if (arrastre) return
      const aqui = cual()
      // En un equipo lento, todavía va en camino.
      if (aqui !== meta && performance.now() - pedida < 800) return void (descanso = setTimeout(descansar, 200))
      meta = aqui
      if (da && Math.abs(aqui - medio - valores.length / 2) > valores.length) saltar(medio + (aqui % valores.length))
    }
    caja.addEventListener("scroll", () => {
      pintando ||= requestAnimationFrame(pintar)
      clearTimeout(descanso)
      descanso = setTimeout(descansar, 160)
    }, { passive: true })

    // Con el ratón: la ruedita avanza de uno en uno y también se puede arrastrar.
    let acumulado = 0
    caja.addEventListener("wheel", (evento) => {
      evento.preventDefault()
      acumulado += evento.deltaMode ? evento.deltaY * 33 : evento.deltaY
      if (Math.abs(acumulado) < 30) return
      ir(meta + Math.sign(acumulado) * Math.max(1, Math.round(Math.abs(acumulado) / 100)))
      acumulado = 0
    }, { passive: false })
    let arrastre = null
    caja.addEventListener("pointerdown", (evento) => {
      if (evento.pointerType !== "mouse" || evento.button) return
      arrastre = { y: evento.clientY, desde: caja.scrollTop, movido: false }
      caja.setPointerCapture(evento.pointerId)
    })
    caja.addEventListener("pointermove", (evento) => {
      if (!arrastre) return
      const camino = arrastre.y - evento.clientY
      if (!arrastre.movido && Math.abs(camino) < 5) return
      arrastre.movido = true
      caja.classList.add("arrastrada")
      caja.scrollTop = arrastre.desde + camino
    })
    const soltar = (evento) => {
      if (!arrastre) return
      const { movido } = arrastre
      arrastre = null
      if (movido) {
        ir(cual())
        setTimeout(() => caja.classList.remove("arrastrada"), 350)
      } else if (evento.type === "pointerup") tocar(evento)
    }
    caja.addEventListener("pointerup", soltar)
    caja.addEventListener("pointercancel", soltar)
    const tocar = ({ clientY }) => {
      const { top, height } = caja.getBoundingClientRect()
      ir(cual() + Math.round((clientY - top - height / 2) / alto))
    }
    caja.addEventListener("click", (evento) => evento.pointerType !== "mouse" && evento.detail && tocar(evento))

    caja.addEventListener("keydown", (evento) => {
      const paso = { ArrowUp: 1, ArrowDown: -1 }[evento.key]
      if (paso) {
        evento.preventDefault()
        return ir(da ? meta + paso : Number(!meta))
      }
      if (!/^\d$/.test(evento.key) || !da) return
      tecleado = (evento.timeStamp - ultimaTecla < TECLEO ? tecleado : "") + evento.key
      ultimaTecla = evento.timeStamp
      const busca = [valores.indexOf(tecleado), valores.indexOf(evento.key), valores.findIndex((uno) => uno.startsWith(tecleado))].find((n) => n >= 0)
      if (busca !== undefined) ir(medio + busca)
    })
    return {
      caja, ir, valor: indice,
      poner: (n) => { alto = filas[0].offsetHeight || 1; visto = -1; saltar(medio + n) },
      elegir: (n) => ir(medio + n),
    }
  }

  // ------------------------------------------------------------- Ventana

  let abierta = null
  function abrir(campo, nombre) {
    if (abierta) return
    const actual = /^\d\d:\d\d/.test(campo.value) ? campo.value.slice(0, 5) : ""
    const minutos = actual && !MINUTOS.includes(actual.slice(3)) ? [...MINUTOS, actual.slice(3)].sort() : MINUTOS
    const ventana = nodo("dialog", "reloj", "", { "aria-label": nombre })
    const lectura = nodo("output", "reloj-lectura"), listo = nodo("button", "reloj-listo", "Listo", { type: "button" })
    const leer = () => `${String(ruedas[0].valor() + 12 * ruedas[2].valor()).padStart(2, "0")}:${minutos[ruedas[1].valor()]}`
    // Sin una hora puesta, las ruedas salen en medianoche, que no es hora de ningún tour: hay que girarlas para seguir.
    const pintar = () => {
      const hora = leer(), falta = !actual && hora === "00:00"
      lectura.textContent = falta ? "Gira las ruedas" : hora12(hora)
      lectura.classList.toggle("falta", falta)
      listo.disabled = falta
    }
    const ruedas = [rueda("Hora", HORAS, true, () => lista && pintar()), rueda("Minutos", minutos, true, () => lista && pintar()), rueda("a. m. o p. m.", TURNOS, false, () => lista && pintar())]
    let lista = false
    const poner = (hora) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(campo, hora)
      for (const tipo of ["input", "change"]) campo.dispatchEvent(new Event(tipo, { bubbles: true }))
      cerrar()
    }
    const cerrar = () => ventana.close()
    const aceptar = () => listo.disabled || poner(leer())
    listo.onclick = aceptar
    const volver = nodo("button", "reloj-suave", "Cancelar", { type: "button" })
    volver.onclick = cerrar
    const pie = nodo("div", "reloj-pie")
    if (actual && !campo.required) {
      const quitar = nodo("button", "reloj-suave", "Quitar", { type: "button" })
      quitar.onclick = () => poner("")
      pie.append(quitar)
    }
    pie.append(volver, listo)
    const marco = nodo("div", "reloj-ruedas")
    marco.append(ruedas[0].caja, nodo("b", "", ":", { "aria-hidden": "true" }), ruedas[1].caja, ruedas[2].caja)
    ventana.append(nodo("p", "reloj-nombre", nombre), lectura, marco, pie)

    ventana.addEventListener("keydown", (evento) => {
      evento.stopPropagation()
      const turno = { a: 0, p: 1 }[evento.key.toLowerCase()]
      if (turno !== undefined) ruedas[2].ir(turno)
      if (evento.key === "Enter" && evento.target.matches(".reloj-rueda")) { evento.preventDefault(); aceptar() }
    })
    // Lo que pasa aquí dentro no le llega a la página: un toque en la ventana no abre la fila que está debajo.
    for (const tipo of ["click", "pointerdown", "mousedown", "touchstart", "touchmove", "wheel"]) ventana.addEventListener(tipo, (evento) => {
      evento.stopPropagation()
      if (tipo === "click" && evento.target === ventana) cerrar()
    }, { passive: true })
    ventana.addEventListener("close", (evento) => {
      evento.stopPropagation()
      ventana.remove()
      abierta = null
      campo.nextElementSibling?.focus({ preventScroll: true })
    })
    ;(campo.closest("dialog, [role=dialog]") ?? document.body).append(ventana)
    abierta = ventana
    ventana.showModal()
    ruedas[0].poner(actual ? actual.slice(0, 2) % 12 : 0)
    ruedas[1].poner(actual ? minutos.indexOf(actual.slice(3)) : 0)
    ruedas[2].poner(actual >= "12" ? 1 : 0)
    lista = true
    pintar()
    ruedas[0].caja.focus({ preventScroll: true })
  }

  // -------------------------------------------------------------- Campos

  const RELOJ = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>'
  const nombreDe = (campo) => {
    const rotulo = campo.labels?.[0]
    return campo.getAttribute("aria-label") || (rotulo && (rotulo.contains(campo) ? rotulo.firstElementChild !== campo && rotulo.firstElementChild?.textContent || rotulo.firstChild?.textContent : rotulo.textContent)?.trim()) || "Hora"
  }

  /** El campo sigue en su lugar, sin verse, y guarda la hora. Lo que se ve y se toca es el botón. */
  function vestir(campo) {
    const boton = nodo("button", `${campo.className} reloj-campo`, "", { type: "button", "aria-haspopup": "dialog" })
    const texto = nodo("span", "")
    boton.append(texto)
    boton.insertAdjacentHTML("beforeend", RELOJ)
    const igualar = () => {
      const hora = campo.value
      texto.textContent = hora ? hora12(hora) : "Escoge la hora"
      boton.classList.toggle("vacio", !hora)
      boton.hidden = campo.hidden
      boton.disabled = campo.disabled
      boton.setAttribute("aria-label", `${nombreDe(campo)}: ${hora ? hora12(hora) : "sin escoger"}`)
      const mal = campo.getAttribute("aria-invalid")
      if (mal) boton.setAttribute("aria-invalid", mal)
      else boton.removeAttribute("aria-invalid")
    }
    // La página también pone la hora sin avisar: se escucha ahí mismo. React ya envuelve esta propiedad y se respeta la suya.
    const previa = Object.getOwnPropertyDescriptor(campo, "value") ?? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
    Object.defineProperty(campo, "value", { configurable: true, enumerable: previa.enumerable, get() { return previa.get.call(this) }, set(valor) { previa.set.call(this, valor); igualar() } })
    campo.dataset.reloj = ""
    campo.tabIndex = -1
    campo.step = "any"
    campo.setAttribute("aria-hidden", "true")
    campo.addEventListener("input", igualar)
    campo.addEventListener("focus", () => boton.focus())
    campo.addEventListener("click", (evento) => { evento.preventDefault(); if (!boton.disabled) abrir(campo, nombreDe(campo)) })
    boton.addEventListener("click", (evento) => { evento.preventDefault(); abrir(campo, nombreDe(campo)) })
    new MutationObserver(igualar).observe(campo, { attributes: true, attributeFilter: ["hidden", "disabled", "aria-invalid", "value"] })
    campo.after(boton)
    igualar()
  }

  // --------------------------------------------------------------- Texto

  const MILITAR = /(^|[^\d:.])([01]\d|2[0-3]):([0-5]\d)(?!:?\d)(?!\s*[ap]\.?\s?m\b)(\.(?=\s|$|<))?/gi
  const enDoce = (texto) => texto.replace(MILITAR, (_, antes, horas, minutos) => antes + hora12(`${horas}:${minutos}`))
  const SOLA = /^\d+:\d\d\s[ap]\.\sm\.$/
  const AJENO = "script, style, textarea, input, [contenteditable=true], .reloj"

  /** Mientras React no termina de montar algo, no se toca: la haría empezar de nuevo. */
  const esNext = Boolean(document.querySelector('script[src*="/_next/"]'))
  const montado = (elemento) => !esNext || elemento.closest(".ea") || Object.keys(elemento).some((clave) => clave.startsWith("__react"))

  function leerTextos(raiz) {
    const textos = raiz.nodeType === 3 ? [raiz] : []
    if (!textos.length) for (const paso = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT); paso.nextNode();) textos.push(paso.currentNode)
    for (const texto of textos) {
      const nuevo = texto.data.includes(":") && enDoce(texto.data)
      if (nuevo && nuevo !== texto.data && texto.parentElement && montado(texto.parentElement) && !texto.parentElement.closest(AJENO)) {
        texto.data = nuevo
        // Las columnas de Epic se hicieron para "07:30": con a. m. se cortaría.
        if (SOLA.test(nuevo) && texto.parentElement.matches('.truncate, [class*="grid-cols-[48px"] > *')) texto.parentElement.classList.add("hora-12")
      }
    }
  }
  function revisar(raices) {
    raices.forEach(leerTextos)
    for (const campo of document.querySelectorAll("input[type=time]:not([data-reloj])")) if (montado(campo)) vestir(campo)
    // El mensaje de WhatsApp para el guía va dentro del enlace.
    for (const enlace of document.querySelectorAll('a[href*="wa.me/"]')) {
      const destino = enlace.getAttribute("href"), nuevo = destino.replace(/(Hora%3A%20)(\d\d)%3A(\d\d)(?=%0A|$)/, (_, antes, horas, minutos) => antes + encodeURIComponent(hora12(`${horas}:${minutos}`).replace(/\u00a0/g, " ")))
      if (nuevo !== destino && montado(enlace)) enlace.setAttribute("href", nuevo)
    }
  }

  const ESTILO = `
input[data-reloj] { position: absolute !important; width: 1px !important; min-width: 0 !important; height: 1px !important; min-height: 0 !important; padding: 0 !important; margin: 0 !important; border: 0 !important; opacity: 0 !important; pointer-events: none !important; }
.hora-12 { overflow: visible !important; font-size: 14px !important; letter-spacing: -.02em; }
[class*="grid-cols-[48px"]:has(> .hora-12) { grid-template-columns: 68px minmax(0, 1fr) auto; }
.reloj-campo { display: inline-flex; align-items: center; justify-content: space-between; gap: 10px; text-align: left; white-space: nowrap; font-variant-numeric: tabular-nums; cursor: pointer; }
.reloj-campo[hidden] { display: none; }
.reloj-campo svg { flex: none; opacity: .65; }
.reloj-campo.vacio span { opacity: .72; }
.reloj { --fondo: var(--carta, var(--popover, #fff)); --letra: var(--tinta, var(--popover-foreground, #192230)); --suave: var(--tenue, var(--muted-foreground, #556376)); --raya: var(--linea, var(--border, #d8dfe9)); --tono: var(--lima, var(--primary, #1a7a52)); --encima: var(--sobre-lima, var(--primary-foreground, #fff)); --fila: 48px;
  position: fixed; inset: 0; box-sizing: border-box; display: grid; gap: 4px; width: min(400px, 100vw); max-width: none; height: fit-content; max-height: 100dvh; margin: auto auto 0; padding: 20px 20px calc(20px + env(safe-area-inset-bottom)); overflow: hidden; border: 1px solid var(--raya); border-radius: 28px 28px 0 0; background: var(--fondo); color: var(--letra); box-shadow: 0 24px 70px rgb(0 0 0 / .4); pointer-events: auto; text-align: center; animation: reloj-sube .28s cubic-bezier(.2, .8, .2, 1); }
.reloj:not([open]) { display: none; }
.reloj::backdrop { background: rgb(8 10 12 / .6); backdrop-filter: blur(3px); }
.reloj * { box-sizing: border-box; margin: 0; }
.reloj-nombre { color: var(--suave); font-size: 15px; font-weight: 600; }
.reloj-lectura { display: block; min-height: 50px; font-size: 38px; font-weight: 800; line-height: 50px; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.reloj-lectura.falta { font-size: 24px; color: var(--suave); }
.reloj-ruedas { position: relative; isolation: isolate; display: grid; grid-template-columns: 1fr 12px 1fr 1.1fr; align-items: center; height: calc(var(--fila) * 5); margin: 8px 0 14px; }
.reloj-ruedas::before { content: ""; position: absolute; z-index: -1; inset: calc(var(--fila) * 2) 0; border-radius: 16px; background: color-mix(in srgb, var(--tono) 18%, transparent); box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--tono) 55%, transparent); }
.reloj-ruedas > b { font-size: 28px; line-height: 1; transform: translateY(-2px); }
.reloj-rueda { height: 100%; padding: calc(var(--fila) * 2) 0; overflow-y: scroll; overscroll-behavior: contain; scroll-snap-type: y mandatory; scrollbar-width: none; cursor: grab; touch-action: pan-y; user-select: none; -webkit-user-select: none; border-radius: 16px; outline-offset: -3px; -webkit-mask: linear-gradient(transparent, #000 32%, #000 68%, transparent); mask: linear-gradient(transparent, #000 32%, #000 68%, transparent); }
.reloj-rueda::-webkit-scrollbar { display: none; }
.reloj-rueda.arrastrada { scroll-snap-type: none; cursor: grabbing; }
.reloj-rueda:focus-visible { outline: none; }
.reloj-rueda:focus-visible span { color: var(--tono); }
.reloj-rueda span { display: grid; place-items: center; height: var(--fila); scroll-snap-align: center; font-size: 30px; font-weight: 700; font-variant-numeric: tabular-nums; will-change: transform; }
.reloj-rueda:last-child span { font-size: 23px; }
.reloj-pie { display: flex; gap: 10px; }
.reloj-pie button { flex: 1; min-height: 52px; padding: 0 12px; border: 0; border-radius: 99px; font: inherit; font-size: 17px; font-weight: 700; cursor: pointer; }
.reloj-suave { background: color-mix(in srgb, var(--letra) 10%, transparent); color: inherit; }
.reloj-listo { background: var(--tono); color: var(--encima); }
.reloj-listo:disabled { opacity: .4; cursor: default; }
.reloj-pie button:focus-visible { outline: 3px solid var(--tono); outline-offset: 2px; }
@keyframes reloj-sube { from { transform: translateY(40px); opacity: 0; } }
@media (min-width: 640px) { .reloj { margin: auto; border-radius: 28px; } }
@media (max-height: 560px) { .reloj { --fila: 36px; } }
@media (prefers-reduced-motion: reduce) { .reloj { animation: none; } }`
  document.head.append(nodo("style", "", ESTILO))

  new MutationObserver((cambios) => {
    const raices = new Set()
    for (const { type, target, addedNodes } of cambios) {
      if (type === "characterData") raices.add(target)
      else for (const nuevo of addedNodes) if (nuevo.nodeType === 1 || nuevo.nodeType === 3) raices.add(nuevo)
    }
    revisar([...raices].filter((raiz) => raiz.isConnected))
  }).observe(document.body, { childList: true, characterData: true, subtree: true })
  // Al abrir la página, React monta por partes y no avisa: se vuelve a mirar todo durante los primeros segundos.
  const todo = () => revisar([document.body])
  todo()
  if (esNext) {
    const intento = setInterval(todo, 120)
    setTimeout(() => clearInterval(intento), 8000)
    setInterval(todo, 3000)
  }
})()
