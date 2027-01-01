// El panel del agente dentro de Epic. Reemplaza la vista de /asistente y habla con /api/agente.
;(() => {
  const h = (etiqueta, atributos = {}, ...hijos) => {
    const nodo = document.createElement(etiqueta)
    for (const [nombre, valor] of Object.entries(atributos)) {
      if (valor === undefined || valor === null || valor === false) continue
      if (nombre.startsWith("on")) nodo.addEventListener(nombre.slice(2), valor)
      else if (nombre in nodo && nombre !== "list") nodo[nombre] = valor
      else nodo.setAttribute(nombre, valor)
    }
    nodo.append(...hijos.flat(3).filter((hijo) => hijo !== null && hijo !== undefined && hijo !== false))
    return nodo
  }
  const boton = (texto, onclick, clase = "") => h("button", { type: "button", className: `ea-boton ${clase}`, onclick }, texto)

  async function pedir(ruta, cuerpo) {
    let respuesta
    try {
      respuesta = await fetch(`/api/agente/${ruta}`, cuerpo && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
      })
    } catch {
      throw new Error("No hay conexión con Epic. Inténtalo otra vez.")
    }
    const datos = await respuesta.json().catch(() => ({}))
    if (!respuesta.ok) throw new Error(datos.error ?? "No se pudo completar. Inténtalo otra vez.")
    return datos
  }

  async function copiar(texto, origen) {
    const antes = origen.textContent
    try {
      await navigator.clipboard.writeText(texto)
      origen.textContent = "Copiado"
    } catch {
      origen.textContent = "No se pudo copiar"
    }
    setTimeout(() => (origen.textContent = antes), 1800)
  }

  const fechaLarga = (fecha) =>
    new Date(`${fecha}T12:00:00Z`).toLocaleDateString("es-CR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })
  const momento = (ms) =>
    new Date(ms).toLocaleString("es-CR", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Costa_Rica" })
  const mover = (fecha, dias) => new Date(Date.parse(`${fecha}T12:00:00Z`) + dias * 86400000).toISOString().slice(0, 10)
  const hoyEnCostaRica = () => new Date(Date.now() - 6 * 3600000).toISOString().slice(0, 10)
  const cuenta = (cantidad, uno, varios) => `${cantidad} ${cantidad === 1 ? uno : varios}`

  // ---------------------------------------------------------------- Chat

  const IDEAS = [
    ["Preguntar o pedir por escrito", ["Escríbeme la operación de mañana", "¿Qué me falta resolver para mañana?", "Redacta un mensaje para "]],
    ["Cambiar datos", ["Pasa la reserva T… para el viernes a las 7:30", "Agrega un guía nuevo: "]],
    ["Cuentas en dólares", ["¿Cuánto se le debe a cada guía?", "¿Cuánto ganamos la semana pasada?"]],
    ["Reservas nuevas", ["Crea una reserva: ", "Pega aquí el mensaje de un hotel o cliente: "]],
  ]
  const conversacion = []
  let ocupado = false
  const mensajes = h("div", { className: "ea-mensajes", role: "log", "aria-live": "polite" })
  const escribir = h("textarea", {
    rows: 1, maxLength: 6000, "aria-label": "Mensaje para el agente", placeholder: "Escribe o habla",
    oninput: () => ajustar(),
    onkeydown: (evento) => {
      if (evento.key !== "Enter" || evento.shiftKey || evento.isComposing) return
      evento.preventDefault()
      enviar(escribir.value)
    },
  })
  const enviarBoton = h("button", { type: "submit", className: "ea-boton ea-fuerte" }, "Enviar")

  // El micrófono graba, el servidor lo pasa a texto y sale como un mensaje más. Los cambios se aprueban igual.
  const GRABACION_MAXIMA = 60
  let grabando = null
  const ICONO_VOZ = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg><span></span>'
  const microfono = h("button", { type: "button", innerHTML: ICONO_VOZ, className: "ea-boton ea-micro", "aria-label": "Hablarle al agente", hidden: !window.MediaRecorder || !navigator.mediaDevices, onclick: () => (grabando ? grabando.terminar(true) : grabar()) })
  const cancelarVoz = h("button", { type: "button", className: "ea-boton", hidden: true, onclick: () => grabando?.terminar(false) }, "Cancelar")
  const avisoVoz = h("p", { className: "ea-voz ea-tenue", role: "status", hidden: true })
  const decirVoz = (texto, falla) => {
    avisoVoz.hidden = !texto
    avisoVoz.className = `ea-voz ${falla ? "ea-falla" : "ea-tenue"}`
    avisoVoz.textContent = texto
  }

  async function grabar() {
    if (ocupado) return
    let entrada
    microfono.disabled = true
    try {
      entrada = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      return decirVoz("Para hablarle, permite el micrófono a sistemaepiccr.com en los ajustes del navegador.", true)
    } finally {
      microfono.disabled = false
    }
    const partes = []
    const grabadora = new MediaRecorder(entrada)
    const inicioVoz = Date.now()
    const vaPor = () => {
      const segundos = Math.floor((Date.now() - inicioVoz) / 1000)
      microfono.lastChild.textContent = `Enviar 0:${String(Math.min(segundos, 59)).padStart(2, "0")}`
      if (segundos >= GRABACION_MAXIMA) grabando?.terminar(true)
    }
    const reloj = setInterval(vaPor, 250)
    const cambiar = (si) => {
      microfono.classList.toggle("ea-grabando", si)
      cancelarVoz.hidden = !si
      escribir.hidden = enviarBoton.hidden = si
      if (!si) microfono.lastChild.textContent = ""
    }
    grabando = {
      terminar(sirve) {
        clearInterval(reloj)
        grabando = null
        grabadora.onstop = () => {
          for (const pista of entrada.getTracks()) pista.stop()
          cambiar(false)
          decirVoz("")
          if (sirve) dictar(new Blob(partes, { type: grabadora.mimeType }))
        }
        grabadora.stop()
      },
    }
    grabadora.ondataavailable = ({ data }) => partes.push(data)
    grabadora.start()
    cambiar(true)
    vaPor()
    decirVoz("Te escucho. Di el nombre del huésped o el código y lo que quieres cambiar.")
  }

  async function dictar(audio) {
    microfono.disabled = enviarBoton.disabled = true
    decirVoz("Escribiendo lo que dijiste…")
    try {
      const respuesta = await pedir("voz", { audio: await comoWav(audio) })
      if (respuesta.aviso) throw new Error(respuesta.aviso)
      decirVoz("")
      enviarBoton.disabled = false
      enviar([escribir.value.trim(), respuesta.texto].filter(Boolean).join(" "))
    } catch (error) {
      decirVoz(error.message, true)
      enviarBoton.disabled = false
    }
    microfono.disabled = false
  }

  /** Cada teléfono graba en su formato. Aquí todos quedan igual: una sola voz, 16 mil muestras por segundo. */
  async function comoWav(audio) {
    const contexto = new (window.AudioContext ?? window.webkitAudioContext)()
    const grabado = await contexto.decodeAudioData(await audio.arrayBuffer()).catch(() => { throw new Error("No se grabó nada. Inténtalo otra vez.") }).finally(() => contexto.close())
    const taller = new OfflineAudioContext(1, Math.max(1, Math.ceil(grabado.duration * 16000)), 16000)
    const fuente = taller.createBufferSource()
    fuente.buffer = grabado
    fuente.connect(taller.destination)
    fuente.start()
    const muestras = (await taller.startRendering()).getChannelData(0)
    const vista = new DataView(new ArrayBuffer(44 + muestras.length * 2))
    const letras = (lugar, texto) => [...texto].forEach((letra, i) => vista.setUint8(lugar + i, letra.charCodeAt(0)))
    letras(0, "RIFF"); vista.setUint32(4, 36 + muestras.length * 2, true); letras(8, "WAVEfmt ")
    vista.setUint32(16, 16, true); vista.setUint16(20, 1, true); vista.setUint16(22, 1, true); vista.setUint32(24, 16000, true)
    vista.setUint32(28, 32000, true); vista.setUint16(32, 2, true); vista.setUint16(34, 16, true)
    letras(36, "data"); vista.setUint32(40, muestras.length * 2, true)
    muestras.forEach((valor, i) => vista.setInt16(44 + i * 2, Math.max(-1, Math.min(1, valor)) * 32767, true))
    const direccion = await new Promise((listo) => { const lector = new FileReader(); lector.onload = () => listo(lector.result); lector.readAsDataURL(new Blob([vista])) })
    return direccion.slice(direccion.indexOf(",") + 1)
  }

  function ajustar() {
    escribir.style.height = "auto"
    escribir.style.height = `${Math.min(escribir.scrollHeight + 2, 200)}px`
  }
  function preparar(texto) {
    escribir.value = texto
    ajustar()
    escribir.focus()
  }

  const inicio = () =>
    h("div", { className: "ea-inicio" },
      h("h2", {}, "¿Qué necesitas hacer?"),
      h("p", { className: "ea-tenue" }, "Escríbelo como se lo dirías a una persona. Antes de guardar un cambio te lo enseño para que lo apruebes."),
      h("div", { className: "ea-ideas" },
        IDEAS.map(([titulo, frases]) =>
          h("div", {}, h("h3", {}, titulo),
            frases.map((frase) => h("button", { type: "button", onclick: () => (/[\s…]$|…/.test(frase) ? preparar(frase) : enviar(frase)) }, frase.trim()))),
        ),
      ),
    )

  const tabla = ({ columnas, filas }) =>
    h("div", { className: "ea-tabla", tabIndex: 0 },
      h("table", {},
        h("thead", {}, h("tr", {}, columnas.map((columna) => h("th", { scope: "col" }, columna)))),
        h("tbody", {}, filas.map((fila) => h("tr", {}, fila.map((valor) => h("td", { className: valor.length > 26 ? "ea-largo" : "" }, valor))))),
      ),
    )

  const detalle = (lineas) =>
    h("dl", {}, lineas.map(({ campo, antes, despues }) => [
      h("dt", {}, campo),
      h("dd", {}, antes !== null && h("del", {}, antes), h("strong", {}, despues)),
    ]))

  function propuesta({ id, operaciones }) {
    const varios = operaciones.length > 1
    const marcas = operaciones.map(({ titulo, elegir: dudosa }) => h("input", { type: "checkbox", checked: !dudosa, "aria-label": `Incluir ${titulo}`, onchange: () => contar() }))
    const estado = h("span", { role: "status" })
    const guardar = boton("Guardar en Epic", async () => {
      const incluidos = marcas.flatMap((marca, indice) => (!varios || marca.checked ? [indice] : []))
      for (const control of [...marcas, guardar, descartar]) control.disabled = true
      estado.className = "ea-tenue"
      estado.textContent = "Guardando…"
      try {
        const respuesta = await pedir("aprobar", { id, incluidos })
        if (respuesta.aviso) throw new Error(respuesta.aviso)
        estado.textContent = respuesta.texto
        guardar.replaceWith(deshacerBoton(id, estado))
        descartar.remove()
        conversacion.push({ rol: "agente", texto: respuesta.texto })
        cargarHoy()
      } catch (error) {
        estado.className = "ea-falla"
        estado.textContent = error.message
        for (const control of [...marcas, guardar, descartar]) control.disabled = false
      }
    }, "ea-fuerte")
    const descartar = boton("Descartar", () => {
      tarjeta.replaceWith(h("p", { className: "ea-tenue" }, "Descartado, no se guardó nada."))
      conversacion.push({ rol: "agente", texto: "El cambio se descartó." })
    })
    const contar = () => {
      const cantidad = marcas.filter(({ checked }) => checked).length
      guardar.disabled = !cantidad
      guardar.textContent = varios && cantidad ? `Guardar ${cantidad} en Epic` : "Guardar en Epic"
    }
    const tarjeta = h("section", { className: "ea-propuesta", "aria-label": "Cambio por aprobar" },
      h("header", {}, varios ? (operaciones.some(({ elegir: dudosa }) => dudosa) ? "Hay varias reservas así. Marca las que quieres cambiar" : `Revisa estos ${operaciones.length} cambios`) : "Revisa el cambio antes de guardarlo"),
      h("div", { className: "ea-cambios" }, operaciones.map(({ titulo, lineas, avisos }, indice) =>
        h("div", { className: "ea-cambio" },
          varios ? marcas[indice] : h("span", {}),
          h("div", {}, h("h4", {}, titulo), detalle(lineas), avisos.map((aviso) => h("p", { className: "ea-aviso" }, aviso))),
        ))),
      h("div", { className: "ea-pie" }, guardar, descartar, estado),
    )
    contar()
    return tarjeta
  }

  function deshacerBoton(id, estado) {
    const control = boton("Deshacer", async () => {
      control.disabled = true
      try {
        const respuesta = await pedir("deshacer", { id })
        if (respuesta.aviso) throw new Error(respuesta.aviso)
        estado.className = "ea-tenue"
        estado.textContent = respuesta.texto
        control.remove()
        cargarHoy()
      } catch (error) {
        estado.className = "ea-falla"
        estado.textContent = error.message
        control.disabled = false
      }
    })
    return control
  }

  const bloque = ({ texto, tabla: filas, datos }) => [
    texto && h("p", {}, texto),
    datos && h("dl", { className: "ea-datos" }, datos.map(([nombre, valor]) => h("div", {}, h("dt", {}, nombre), h("dd", {}, valor)))),
    filas && tabla(filas),
  ]

  function pintar(respuesta) {
    return h("div", { className: "ea-suyo" },
      bloque(respuesta),
      respuesta.bloques?.map(bloque),
      respuesta.propuesta && propuesta(respuesta.propuesta),
      respuesta.eliminar && eliminarEnChat(respuesta.eliminar),
      respuesta.irAEliminar && h("div", { className: "ea-opciones" }, boton("Buscarla en Eliminar", () => mostrar("eliminar"))),
      respuesta.aviso && h("p", {}, respuesta.aviso),
      respuesta.opciones?.length > 0 && h("div", { className: "ea-opciones" }, respuesta.opciones.map((opcion) => boton(opcion, () => enviar(opcion), "ea-chico"))),
      respuesta.copiar && h("div", { className: "ea-propuesta" },
        h("header", {}, "Respuesta para el cliente"),
        h("div", { className: "ea-cambio" }, h("span", {}), h("p", {}, respuesta.copiar)),
        h("div", { className: "ea-pie" }, boton("Copiar respuesta", (evento) => copiar(respuesta.copiar, evento.currentTarget), "ea-chico"))),
      respuesta.whatsapp && h("div", { className: "ea-propuesta" },
        h("header", {}, "Para tu WhatsApp"),
        h("div", { className: "ea-cambio" }, h("span", {}), h("p", { style: "white-space:pre-wrap" }, respuesta.whatsapp.texto)),
        h("div", { className: "ea-pie" },
          h("a", { className: "ea-boton ea-fuerte", target: "_blank", rel: "noreferrer", href: `https://wa.me/${respuesta.whatsapp.telefono ?? ""}?text=${encodeURIComponent(respuesta.whatsapp.texto)}` }, "Enviar a mi WhatsApp"),
          boton("Copiar", (evento) => copiar(respuesta.whatsapp.texto, evento.currentTarget)))),
      respuesta.escrito && h("div", { className: "ea-opciones" },
        respuesta.operacion && boton("Revisar y asignar guías", () => abrirOperacion(respuesta.operacion), "ea-fuerte"),
        boton("Copiar", (evento) => copiar(respuesta.texto, evento.currentTarget))),
    )
  }

  /** Lo que el modelo necesita recordar de cada respuesta, sin mandarle las tablas. */
  const recordar = ({ texto, aviso, opciones, bloques, propuesta: cambio }) =>
    [texto, aviso, opciones?.join(", "), bloques?.map((uno) => uno.texto).join(" "), cambio && `Propuse: ${cambio.operaciones.slice(0, 5).map(({ titulo }) => titulo).join("; ")}`]
      .filter(Boolean).join(" ").slice(0, 4000)

  async function enviar(texto) {
    if (ocupado || !texto.trim()) return
    ocupado = true
    enviarBoton.disabled = true
    if (!conversacion.length) mensajes.replaceChildren()
    conversacion.push({ rol: "usuario", texto })
    preparar("")
    const espera = h("p", { className: "ea-pensando" }, "Revisando Epic…")
    mensajes.append(h("div", { className: "ea-mio" }, texto), espera)
    espera.scrollIntoView({ block: "end" })
    let salida
    try {
      const respuesta = await pedir("chat", { mensajes: conversacion.slice(-7) })
      conversacion.push({ rol: "agente", texto: recordar(respuesta) })
      salida = pintar(respuesta)
    } catch (error) {
      conversacion.pop()
      salida = h("div", { className: "ea-suyo" }, h("p", { className: "ea-falla" }, error.message),
        h("div", {}, boton("Escribirlo otra vez", () => preparar(texto), "ea-chico")))
    }
    espera.replaceWith(salida)
    salida.previousElementSibling?.scrollIntoView({ block: "start", behavior: "smooth" })
    ocupado = false
    enviarBoton.disabled = false
  }

  const hoy = h("section", { className: "ea-tarjeta" })
  const correos = h("section", { className: "ea-tarjeta" })

  async function cargarHoy() {
    try {
      const { datos, porAutorizar, hoteles, clientes } = await pedir("hoy")
      navigator.setAppBadge?.((hoteles ?? 0) + (clientes ?? 0)).catch(() => {})
      pestanas.hoteles.replaceChildren(vistas.hoteles[0], ...(hoteles ? [h("b", {}, String(hoteles))] : []))
      pestanas.control.replaceChildren(vistas.control[0], ...(clientes ? [h("b", {}, String(clientes))] : []))
      raiz.querySelector('[role="tab"][aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "center" })
      pestanas.operacion.replaceChildren(vistas.operacion[0], ...(porAutorizar ? [h("b", {}, "Por autorizar")] : []))
      hoy.replaceChildren(h("h2", {}, "Hoy"), h("dl", { className: "ea-lista" }, datos.map(([nombre, valor]) => h("div", {}, h("dt", {}, nombre), h("dd", {}, valor)))))
    } catch (error) {
      hoy.replaceChildren(h("h2", {}, "Hoy"), h("p", { className: "ea-tenue" }, error.message))
    }
  }
  async function cargarCorreos() {
    try {
      const { correos: lista } = await pedir("correos")
      correos.replaceChildren(h("h2", {}, "Correos recientes"),
        ...(lista.length ? lista.map(({ texto, recibido }) =>
          h("button", { type: "button", className: "ea-correo", title: "Pasar al chat", onclick: () => preparar(texto) },
            h("span", {}, texto.split("\n")[0]), h("span", { className: "ea-tenue" }, momento(recibido)))) : [h("p", { className: "ea-tenue" }, "No hay correos.")]))
    } catch {
      correos.replaceChildren(h("h2", {}, "Correos recientes"), h("p", { className: "ea-tenue" }, "No se pudieron cargar."))
    }
  }

  const vistaChat = h("div", { className: "ea-chat" },
    h("div", { className: "ea-tarjeta ea-conversacion" }, mensajes, avisoVoz,
      h("form", { className: "ea-redactar", onsubmit: (evento) => { evento.preventDefault(); enviar(escribir.value) } }, escribir, cancelarVoz, microfono, enviarBoton)),
    h("aside", { className: "ea-lado" }, hoy, correos),
  )
  mensajes.append(inicio())

  // ----------------------------------------------------------- Operación

  const hoja = h("div", { className: "ea-hoja" })
  let pedido = 0

  const elegir = (etiqueta, lista, valor, onchange, vacio) =>
    h("select", { "aria-label": etiqueta, onchange }, h("option", { value: "" }, vacio),
      lista.map(({ id, nombre }) => h("option", { value: id, selected: id === valor }, nombre)))

  async function abrirOperacion(fecha) {
    mostrar("operacion")
    const turno = ++pedido
    const encabezado = (resto) => h("div", { className: "ea-barra" },
      h("div", { className: "ea-fecha" },
        fecha && boton("Anterior", () => abrirOperacion(mover(fecha, -1)), "ea-chico"),
        fecha && h("input", { type: "date", value: fecha, "aria-label": "Día de la operación", onchange: (evento) => evento.target.value && abrirOperacion(evento.target.value) }),
        fecha && boton("Siguiente", () => abrirOperacion(mover(fecha, 1)), "ea-chico")),
      resto)
    hoja.replaceChildren(encabezado(), h("p", { className: "ea-vacio ea-pensando" }, "Preparando la operación…"))
    let datos
    try {
      datos = await pedir(`operacion${fecha ? `?fecha=${fecha}` : ""}`)
      if (datos.aviso) throw new Error(datos.aviso)
    } catch (error) {
      if (turno === pedido) hoja.replaceChildren(encabezado(boton("Reintentar", () => abrirOperacion(fecha))), h("p", { className: "ea-vacio ea-falla" }, error.message))
      return
    }
    if (turno !== pedido) return
    fecha = datos.fecha
    const estado = h("span", { role: "status", className: "ea-tenue" })
    const faltan = h("span", { className: "ea-tenue" })
    const mensajesGuias = h("div")
    const reservas = datos.salidas.flatMap(({ reservas: lista }) => lista)
    const personas = datos.salidas.reduce((suma, salida) => suma + salida.personas, 0)
    const contar = () => {
      const sinGuia = datos.salidas.filter(({ guia }) => !guia).length
      faltan.textContent = `${cuenta(datos.salidas.length, "salida", "salidas")}, ${cuenta(personas, "pasajero", "pasajeros")}, ${sinGuia ? `${sinGuia} sin guía` : "todas con guía"}`
    }
    const mandar = async (ruta, espera) => {
      botones(true)
      estado.className = "ea-tenue"
      estado.textContent = espera
      try {
        const respuesta = await pedir(ruta, {
          fecha,
          asignaciones: datos.salidas.flatMap(({ guia, reservas: lista }) =>
            lista.map((reserva) => ({
              id: reserva.id,
              guia: guia || null,
              chofer: (reserva.nuevoChofer ?? reserva.chofer) || null,
              antes: { guia: reserva.guia, chofer: reserva.chofer },
            }))),
        })
        if (respuesta.aviso) throw new Error(respuesta.aviso)
        for (const { guia, reservas: lista } of datos.salidas)
          for (const reserva of lista) Object.assign(reserva, { guia: guia || null, chofer: (reserva.nuevoChofer ?? reserva.chofer) || null })
        for (const marca of hoja.querySelectorAll(".ea-propuesto")) marca.classList.remove("ea-propuesto")
        for (const salida of datos.salidas) salida.alGuardar()
        estado.textContent = respuesta.texto ?? ""
        cargarHoy()
        return respuesta
      } catch (error) {
        estado.className = "ea-falla"
        estado.textContent = error.message
      } finally {
        botones(false)
      }
    }
    const guardar = boton("Guardar", async () => {
      if (await mandar("operacion", "Guardando…")) cargarEnvios()
    })
    const autorizar = boton("Autorizar y enviar a los guías", async () => {
      const respuesta = await mandar("autorizar", "Enviando…")
      if (respuesta) pintarEnvios({ ...respuesta, dueno: true })
    }, "ea-fuerte")
    const botones = (quietos) => { guardar.disabled = autorizar.disabled = quietos }
    const cambio = () => {
      autorizar.disabled = false
      autorizar.textContent = "Autorizar y enviar a los guías"
      if (autorizacion.dataset.lista) autorizacion.textContent = "Cambiaste algo. Autoriza otra vez para avisar a los guías que cambian."
    }
    const autorizacion = h("p", { className: "ea-tenue" })
    autorizar.hidden = true

    /** Quién la autorizó y cómo va el mensaje de cada guía. */
    function pintarEnvios({ autorizada, automatico, envios, dueno }) {
      const faltanEnvios = envios.filter(({ estado: uno }) => uno === "por_autorizar").length
      const pendiente = !autorizada || faltanEnvios > 0 || datos.salidas.some(({ asignado, guia, guardada }) => guia && !asignado && !guardada)
      autorizar.hidden = !dueno || fecha < hoyEnCostaRica()
      autorizar.disabled = !pendiente
      autorizar.textContent = !pendiente ? "Autorizada" : autorizada ? "Autorizar cambios y avisar" : "Autorizar y enviar a los guías"
      autorizacion.dataset.lista = pendiente ? "" : "si"
      autorizacion.textContent = !autorizada
        ? `Por autorizar. Los guías todavía no reciben nada${dueno ? "." : "; la autoriza el dueño."}`
        : pendiente
          ? "Hay cambios después de la autorización. Los guías que cambian todavía no lo saben."
          : `Autorizada el ${momento(autorizada.autorizado_en)}`
      mensajesGuias.replaceChildren(...(envios.length ? [h("section", { className: "ea-tarjeta" },
        h("div", { style: "padding:14px 16px" }, h("h2", { style: "font-weight:700" }, "Mensaje para cada guía"),
          h("p", { className: "ea-tenue" }, automatico
            ? "Al autorizar, salen solos por WhatsApp."
            : "El envío solo por WhatsApp aún no está conectado. Al autorizar, toca cada botón y el mensaje se abre listo para enviar.")),
        envios.map((envio) => filaEnvio(envio, fecha, dueno)))] : []))
    }
    const cargarEnvios = () => pedir(`envios?fecha=${fecha}`).then((respuesta) => turno === pedido && pintarEnvios(respuesta)).catch((error) => { autorizacion.textContent = error.message })

    const salidas = datos.salidas.map((salida) => {
      const motivo = h("span", { "data-motivo": "" }, salida.asignado ? "Ya estaba asignado." : (salida.motivo ?? "Nadie libre ha llevado este tour en seis meses. Elige uno."))
      const nombre = h("span", {}, salida.asignado || !salida.guia ? "Guía" : "Guía propuesto")
      salida.alGuardar = () => {
        nombre.textContent = "Guía"
        motivo.textContent = salida.guia ? "Guardado en Epic." : "Falta elegirlo."
        salida.guardada = true
      }
      const campo = h("label", { className: `ea-campo ${salida.asignado || !salida.guia ? "" : "ea-propuesto"}` }, nombre,
        elegir(`Guía para ${salida.tour} de las ${salida.hora}`, datos.guias, salida.guia, (evento) => {
          salida.guia = evento.target.value
          motivo.textContent = "Cambiado por ti."
          contar()
          cambio()
        }, "Sin guía"), motivo)
      return h("article", { className: "ea-salida" },
        h("div", { className: "ea-hora" }, salida.hora ?? "Sin hora"),
        h("div", {}, h("h3", {}, salida.tour), h("p", { className: "ea-tenue" }, cuenta(salida.personas, "pasajero", "pasajeros")),
          salida.reservas.map((reserva) => h("div", { className: "ea-reserva" },
            h("span", {}, h("strong", {}, reserva.cliente), ` ${reserva.codigo}, ${reserva.personas} pax${reserva.hotel ? `, ${reserva.hotel}` : ""}`),
            h("label", {}, elegir(`Chofer de ${reserva.cliente}`, datos.choferes, reserva.chofer, (evento) => { reserva.nuevoChofer = evento.target.value; cambio() }, "Sin chofer"))))),
        campo)
    })
    contar()
    hoja.replaceChildren(
      encabezado(h("div", { className: "ea-fecha ea-acciones" }, estado, boton("Repartir guías", abrirReparto), reservas.length > 0 && [guardar, autorizar])),
      h("div", { className: "ea-barra" }, h("h2", { style: "font-size:18px;font-weight:700" }, `Operación del ${fechaLarga(fecha)}`), faltan),
      ...(reservas.length ? [autorizacion] : []),
      reservas.length ? h("div", { className: "ea-tarjeta" }, salidas) : h("p", { className: "ea-tarjeta ea-vacio" }, "No hay salidas ese día."),
      mensajesGuias,
    )
    if (reservas.length) cargarEnvios()
  }

  /** Todas las salidas próximas sin guía, con uno propuesto para cada una. */
  async function abrirReparto() {
    mostrar("operacion")
    const turno = ++pedido
    const volver = boton("Volver al día", () => abrirOperacion())
    hoja.replaceChildren(h("div", { className: "ea-barra" }, volver), h("p", { className: "ea-vacio ea-pensando" }, "Buscando un guía para cada salida…"))
    let datos
    try {
      datos = await pedir("reparto")
    } catch (error) {
      if (turno === pedido) hoja.replaceChildren(h("div", { className: "ea-barra" }, volver, boton("Reintentar", abrirReparto)), h("p", { className: "ea-vacio ea-falla" }, error.message))
      return
    }
    if (turno !== pedido) return
    const estado = h("span", { role: "status", className: "ea-tenue" })
    const lista = h("div", { className: "ea-dias" })
    const marcadas = new Map()
    let visibles = []
    const contar = () => {
      const cantidad = visibles.filter((salida) => salida.guia && marcadas.get(salida).checked).length
      guardar.disabled = !cantidad
      guardar.textContent = cantidad ? `Asignar ${cuenta(cantidad, "salida", "salidas")}` : "Asignar"
    }
    const guardar = boton("Asignar", async () => {
      const asignaciones = visibles.filter((salida) => salida.guia && marcadas.get(salida).checked)
        .flatMap(({ guia, reservas }) => reservas.map((reserva) => ({ id: reserva.id, guia, antes: reserva.guia })))
      guardar.disabled = true
      estado.className = "ea-tenue"
      estado.textContent = "Guardando…"
      try {
        for (let i = 0; i < asignaciones.length; i += 40) {
          const respuesta = await pedir("reparto", { asignaciones: asignaciones.slice(i, i + 40) })
          if (respuesta.aviso) throw new Error(respuesta.aviso)
        }
        await abrirReparto()
        hoja.prepend(h("p", { role: "status" }, `Listo, asigné guía a ${cuenta(asignaciones.length, "reserva", "reservas")}. Puedes deshacerlo en Cambios guardados.`))
        cargarHoy()
      } catch (error) {
        estado.className = "ea-falla"
        estado.textContent = error.message
        contar()
      }
    }, "ea-fuerte")
    const periodo = h("select", { "aria-label": "Período", onchange: () => pintarDias() },
      [["7", "Próximos 7 días"], ["30", "Próximos 30 días"], ["", "Todas las próximas"]].map(([value, texto]) => h("option", { value, selected: value === "30" }, texto)))
    const filaReparto = (salida) => {
      const marca = h("input", { type: "checkbox", checked: Boolean(salida.guia), disabled: !salida.guia, "aria-label": `Asignar guía a ${salida.tour} de las ${salida.hora}`, onchange: () => contar() })
      marcadas.set(salida, marca)
      const motivo = h("span", {}, salida.motivo ?? "Nadie libre ha llevado este tour en seis meses. Elige uno.")
      return h("article", { className: "ea-salida" },
        h("label", { className: "ea-hora" }, marca, salida.hora ?? "Sin hora"),
        h("div", {}, h("h3", {}, salida.tour), h("p", { className: "ea-tenue" }, `${cuenta(salida.personas, "pasajero", "pasajeros")}. ${salida.reservas.map(({ cliente, codigo }) => `${cliente} (${codigo})`).join(", ")}`)),
        h("label", { className: `ea-campo ${salida.guia ? "ea-propuesto" : ""}` }, elegir(`Guía para ${salida.tour} de las ${salida.hora}`, datos.guias, salida.guia, (evento) => {
          salida.guia = evento.target.value
          marca.checked = Boolean(salida.guia)
          marca.disabled = !salida.guia
          motivo.textContent = "Elegido por ti. Revisa que esté libre."
          contar()
        }, "Sin guía"), motivo))
    }
    function pintarDias() {
      const limite = periodo.value ? mover(datos.hoy, Number(periodo.value)) : "9999"
      const dias = datos.dias.filter(({ fecha }) => fecha <= limite)
      visibles = dias.flatMap(({ salidas }) => salidas)
      lista.replaceChildren(...(dias.length ? dias.map(({ fecha, salidas }) =>
        h("section", { className: "ea-dia" }, h("h2", {}, fechaLarga(fecha)), h("div", { className: "ea-tarjeta" }, salidas.map(filaReparto)))) : [h("p", { className: "ea-tarjeta ea-vacio" }, "Todas las salidas de esos días tienen guía.")]))
      contar()
    }
    hoja.replaceChildren(
      h("div", { className: "ea-barra" }, h("div", { className: "ea-fecha" }, volver, periodo), h("div", { className: "ea-fecha ea-acciones" }, estado, guardar)),
      h("h2", { style: "font-size:18px;font-weight:700" }, "Salidas sin guía"),
      h("p", { className: "ea-tenue" }, "Propongo a quien ya llevó cada tour, sin juntar dos salidas a menos de tres horas. Desmarca lo que no quieras y asigna el resto de una vez."),
      lista)
    pintarDias()
  }

  const SITUACION = {
    por_autorizar: "Espera autorización",
    enviando: "Enviando…",
    enviado: "Enviado por WhatsApp",
    abierto: "Lo abriste en WhatsApp",
    manual: "Falta enviarlo",
    sin_telefono: "Sin número en Epic, no se le envía",
  }
  const filaEnvio = ({ id, guia, telefono, texto, estado }, fecha, dueno) => {
    const situacion = h("span", { className: "ea-tenue" }, SITUACION[estado])
    return h("details", { className: "ea-envio" },
      h("summary", {}, h("strong", {}, guia),
        h("span", { className: "ea-opciones" }, situacion,
          dueno && ["manual", "abierto"].includes(estado) && h("a", {
            className: "ea-boton ea-chico", target: "_blank", rel: "noreferrer", href: `https://wa.me/${telefono}?text=${encodeURIComponent(texto)}`,
            onclick: () => { situacion.textContent = SITUACION.abierto; pedir("abierto", { fecha, guia: id }).catch(() => {}) },
          }, "Enviar por WhatsApp"))),
      h("p", {}, texto), boton("Copiar mensaje", (evento) => copiar(texto, evento.currentTarget), "ea-chico"))
  }

  // ------------------------------------------------------------ Entradas

  const PAISES = "USA:US CAN:CA GBR:GB IRL:IE FRA:FR D:DE DEU:DE ESP:ES ITA:IT PRT:PT NLD:NL BEL:BE CHE:CH AUT:AT SWE:SE NOR:NO DNK:DK FIN:FI ISL:IS POL:PL CZE:CZ SVK:SK HUN:HU ROU:RO GRC:GR UKR:UA RUS:RU TUR:TR ISR:IL IND:IN CHN:CN JPN:JP KOR:KR SGP:SG AUS:AU NZL:NZ ZAF:ZA MEX:MX GTM:GT SLV:SV HND:HN NIC:NI CRI:CR PAN:PA COL:CO VEN:VE ECU:EC PER:PE BOL:BO CHL:CL ARG:AR URY:UY PRY:PY BRA:BR DOM:DO CUB:CU"
  const paises = Object.fromEntries(PAISES.split(" ").map((par) => par.split(":")))
  const pais = (codigo) => (paises[codigo] ? new Intl.DisplayNames("es", { type: "region" }).of(paises[codigo]) : codigo)

  const listaEntradas = h("div", { className: "ea-dias" })
  const buscarEntrada = h("input", { type: "search", placeholder: "Cliente, código o fecha", "aria-label": "Buscar una reserva", oninput: () => pintarEntradas() })
  const vistaEntradas = h("div", { className: "ea-hoja" },
    h("div", { className: "ea-barra" }, buscarEntrada,
      h("a", { className: "ea-boton", href: "https://serviciosenlinea.sinac.go.cr/", target: "_blank", rel: "noreferrer" }, "Abrir SINAC")),
    h("p", { className: "ea-tenue" }, "Sube las fotos de los pasaportes y revisa lo que leyó el agente. Las fotos no se guardan. Para comprar en SINAC, toca cada dato y se copia."),
    listaEntradas)
  let reservasParque = []
  const abiertas = new Map()

  async function cargarEntradas() {
    if (!reservasParque.length) listaEntradas.replaceChildren(h("p", { className: "ea-vacio ea-pensando" }, "Abriendo las reservas del parque…"))
    try {
      reservasParque = (await pedir("entradas")).reservas
      pintarEntradas()
    } catch (error) {
      listaEntradas.replaceChildren(h("p", { className: "ea-vacio ea-falla" }, error.message))
    }
  }

  function pintarEntradas() {
    const buscado = buscarEntrada.value.trim().toLowerCase()
    const visibles = reservasParque.filter(({ codigo, cliente, fecha }) => `${codigo} ${cliente} ${fecha} ${fechaLarga(fecha)}`.toLowerCase().includes(buscado))
    const dias = [...new Set(visibles.map(({ fecha }) => fecha))]
    listaEntradas.replaceChildren(...(dias.length ? dias.map((dia) => h("section", { className: "ea-dia" }, h("h2", {}, fechaLarga(dia)),
      h("div", { className: "ea-tarjeta" }, visibles.filter(({ fecha }) => fecha === dia).map((reserva) => {
        if (!abiertas.has(reserva.id) || abiertas.get(reserva.id).reserva !== reserva) {
          const previa = abiertas.get(reserva.id)
          abiertas.set(reserva.id, { reserva, nodo: previa?.sucia ? previa.nodo : filaEntradas(reserva), sucia: previa?.sucia })
        }
        return abiertas.get(reserva.id).nodo
      })))) : [h("p", { className: "ea-tarjeta ea-vacio" }, buscado ? "No hay reservas así." : "No hay reservas del parque de hoy en adelante.")]))
  }

  /** Achica la foto en el teléfono: basta para leerla y sube rápido. */
  async function prepararFoto(archivo) {
    let imagen
    try {
      imagen = await createImageBitmap(archivo)
    } catch {
      throw new Error(`No pude abrir ${archivo.name}. Súbelo como foto JPG o PNG.`)
    }
    const escala = Math.min(1, 1800 / Math.max(imagen.width, imagen.height))
    const lienzo = h("canvas", { width: Math.round(imagen.width * escala), height: Math.round(imagen.height * escala) })
    lienzo.getContext("2d").drawImage(imagen, 0, 0, lienzo.width, lienzo.height)
    return lienzo.toDataURL("image/jpeg", 0.88)
  }

  function filaEntradas(reserva) {
    let lista = reserva.entradas.map((entrada) => ({ ...entrada }))
    const estado = h("p", { role: "status", className: "ea-tenue" })
    const cuerpoLista = h("div", { className: "ea-pasajeros" })
    const resumen = h("span", { className: "ea-tenue" })
    const nodo = h("details", { className: "ea-envio" })
    const sucia = (si) => { const propia = abiertas.get(reserva.id); if (propia) propia.sucia = si; guardar.hidden = !si; compra.hidden = si || !reserva.entradas.length }
    const fallo = (error) => { estado.className = "ea-falla"; estado.textContent = error.message }

    const actualizar = async (ruta, datos) => {
      estado.className = "ea-tenue"
      estado.textContent = "Guardando…"
      guardar.disabled = compra.disabled = true
      try {
        const respuesta = await pedir(ruta, { reserva: reserva.id, ...datos })
        if (respuesta.aviso) throw new Error(respuesta.aviso)
        abiertas.delete(reserva.id)
        reservasParque = respuesta.reservas
        pintarEntradas()
        const nueva = abiertas.get(reserva.id)
        if (nueva) nueva.nodo.open = true
      } catch (error) {
        fallo(error)
        guardar.disabled = compra.disabled = false
      }
    }
    const guardar = boton("Guardar pasajeros", () => actualizar("entradas", { version: reserva.version, entradas: lista }), "ea-fuerte")
    const comprada = reserva.compra?.cantidad === reserva.entradas.length
    const compra = boton(comprada ? "Quitar marca de comprada" : "Marcar como comprada", () => actualizar("compra", { comprada: !comprada }), comprada ? "" : "ea-fuerte")

    const archivos = h("input", {
      type: "file", accept: "image/*", multiple: true, hidden: true,
      onchange: async () => {
        const fotos = [...archivos.files]
        archivos.value = ""
        subir.disabled = guardar.disabled = true
        const fallas = []
        for (const [i, foto] of fotos.entries()) {
          estado.className = "ea-tenue ea-pensando"
          estado.textContent = `Leyendo pasaporte ${i + 1} de ${fotos.length}…`
          try {
            const respuesta = await pedir("pasaporte", { reserva: reserva.id, imagen: await prepararFoto(foto) })
            if (respuesta.aviso) throw new Error(respuesta.aviso)
            const igual = lista.findIndex(({ pasaporte }) => pasaporte && pasaporte === respuesta.entrada.pasaporte)
            if (igual >= 0) lista[igual] = respuesta.entrada
            else lista.push(respuesta.entrada)
            sucia(true)
            pintar()
          } catch (error) {
            fallas.push(`Foto ${i + 1}: ${error.message}`)
          }
        }
        subir.disabled = guardar.disabled = false
        estado.className = fallas.length ? "ea-falla" : "ea-tenue"
        estado.textContent = fallas.join(" ") || "Compara los datos con las fotos y guarda."
      },
    })
    const subir = boton("Subir pasaportes", () => archivos.click())

    const campo = (entrada, clave, etiqueta, extra = {}) =>
      h("label", {}, h("span", { className: "ea-tenue" }, etiqueta),
        h("input", { value: entrada[clave] ?? "", ...extra, oninput: (evento) => { entrada[clave] = evento.target.value; sucia(true) } }))
    const copia = (texto) => texto && h("button", { type: "button", className: "ea-copia", title: "Copiar", onclick: (evento) => copiar(texto, evento.currentTarget) }, texto)

    let editando = false
    function pintar() {
      const editar = editando || abiertas.get(reserva.id)?.sucia || !guardar.hidden
      cuerpoLista.replaceChildren(...lista.map((entrada, i) => editar
        ? h("div", { className: "ea-pasajero" },
            campo(entrada, "nombre", "Nombre"), campo(entrada, "pasaporte", "Pasaporte", { autocapitalize: "characters" }),
            campo(entrada, "nacimiento", "Nacimiento", { type: "date" }), campo(entrada, "nacionalidad", "País", { maxLength: 3, autocapitalize: "characters" }),
            h("label", {}, h("span", { className: "ea-tenue" }, "Tipo"),
              h("select", { onchange: (evento) => { entrada.tipo = evento.target.value; sucia(true) } },
                h("option", { value: "adulto", selected: entrada.tipo !== "niño" }, "Adulto"), h("option", { value: "niño", selected: entrada.tipo === "niño" }, "Niño"))),
            boton("Quitar", () => { lista.splice(i, 1); sucia(true); pintar() }, "ea-chico"),
            entrada.avisos?.length > 0 && h("p", { className: "ea-aviso" }, entrada.avisos.join(" ")))
        : h("div", { className: "ea-pasajero ea-listo" }, copia(entrada.nombre), copia(entrada.pasaporte),
            copia(entrada.nacimiento && entrada.nacimiento.split("-").reverse().join("/")), copia(entrada.nacionalidad && pais(entrada.nacionalidad)),
            h("span", { className: "ea-tenue" }, entrada.tipo === "niño" ? "Niño" : "Adulto"))))
      corregir.hidden = editar || !lista.length
      const faltan = reserva.personas - lista.length
      resumen.textContent = comprada && reserva.compra ? (faltan > 0 ? `Comprada, sin ${cuenta(faltan, "pasajero", "pasajeros")}` : "Comprada")
        : !lista.length ? "Sin pasaportes"
          : faltan > 0 ? `${faltan === 1 ? "Falta" : "Faltan"} ${cuenta(faltan, "pasaporte", "pasaportes")}`
            : reserva.compra ? "Cambió después de comprar" : "Lista para comprar"
    }
    const corregir = boton("Corregir", () => { editando = true; pintar() })
    guardar.hidden = true
    compra.hidden = !reserva.entradas.length

    nodo.append(
      h("summary", {}, h("span", {}, h("strong", {}, `${reserva.hora ?? ""} ${reserva.cliente}`), h("span", { className: "ea-tenue" }, ` ${reserva.codigo}, ${reserva.personas} pax, ${reserva.tour}`)), resumen),
      cuerpoLista, h("div", { className: "ea-pie" }, archivos, subir, corregir, guardar, compra, estado))
    pintar()
    return nodo
  }

  // ------------------------------------------------------------- Control

  const vistaControl = h("div", { className: "ea-hoja" })
  const seccion = (titulo, explica, ...resto) => h("section", { className: "ea-tarjeta ea-seccion" }, h("header", {}, h("h2", {}, titulo), explica && h("p", { className: "ea-tenue" }, explica)), ...resto)
  const alChat = (texto) => { mostrar("chat"); preparar(texto) }

  /** Envía algo y vuelve a pintar la vista con lo que responde; si falla, lo dice junto al botón. */
  const accion = (texto, ruta, datos, pintarVista, clase = "") => {
    const falla = h("span", { role: "status", className: "ea-falla" })
    const control = boton(texto, async () => {
      const cuerpo = datos()
      if (!cuerpo) return
      control.disabled = true
      falla.textContent = ""
      try {
        const respuesta = await pedir(ruta, cuerpo)
        if (respuesta.aviso) throw new Error(respuesta.aviso)
        pintarVista(respuesta)
        cargarHoy()
      } catch (error) {
        falla.textContent = error.message
        control.disabled = false
      }
    }, clase)
    return [control, falla]
  }

  /** Un cliente al que ya se le respondió y sigue sin reserva, con el motivo de cada tour. */
  function filaSolicitud(una, tours, suyas) {
    const agenda = una.abierta && agendarPara(una, tours)
    const escrita = suyas.find(({ preguntada }) => preguntada)
    return h("div", { className: "ea-pedido" }, h("div", { className: "ea-linea" },
      h("div", {}, h("strong", {}, una.cliente),
        una.pedidos.map((uno) => h("p", {}, `${[uno.nombre, uno.fecha && dicho(uno.fecha, uno.hora), uno.personas && cuenta(uno.personas, "persona", "personas")].filter(Boolean).join(", ")}. `, uno.motivo && h("span", { className: "ea-aviso" }, uno.motivo))),
        una.motivo && h("p", { className: "ea-aviso" }, una.motivo),
        h("p", { className: "ea-tenue" }, escrita ? `${escrita.quien === "agente" ? "El agente le escribió" : "Se le escribió"} el ${momento(escrita.preguntada)}${escrita.respondida ? " y ya respondió" : ""}` : `Escribió el ${momento(una.recibido)}`)),
      h("span", { className: "ea-opciones" }, agenda && boton("Agendar", agenda.abrir, "ea-fuerte ea-chico"), verCorreo(una.id), suyas.length > 0 && accion("Ya está atendida", "descartar", () => ({ ids: suyas.map(({ id }) => id) }), pintarControl, "ea-chico"))), agenda && agenda.nodo)
  }

  /** La respuesta lista: arriba en español para entenderla y cambiarla, abajo lo que recibe el cliente. */
  function redaccionPara({ correo, cliente, respuesta }) {
    const campo = (nombre, valor) => {
      const area = h("textarea", { "aria-label": `${nombre}, ${cliente}` })
      area.value = valor
      const crecer = () => { area.style.height = "auto"; area.style.height = `${area.scrollHeight + 2}px` }
      area.addEventListener("input", crecer)
      return { area, crecer, nodo: h("label", {}, h("strong", {}, nombre), area) }
    }
    const ajeno = respuesta.idioma !== "es"
    const espanol = campo(ajeno ? "En español, para que lo entiendas" : "Tu respuesta", respuesta.es)
    const suyo = ajeno && campo("Lo que recibe, en inglés", respuesta.texto)
    let traducido = respuesta.es
    const [enviar, falla] = accion("Enviar", "preguntar", () => ({ id: respuesta.id, texto: (suyo ?? espanol).area.value, es: espanol.area.value }), pintarControl, "ea-fuerte")
    const pasar = ajeno && boton("Pasar mi cambio al inglés", async () => {
      pasar.disabled = true
      falla.textContent = "Traduciendo…"
      try {
        const listo = await pedir("traducir", { id: respuesta.id, es: espanol.area.value })
        if (listo.aviso) throw new Error(listo.aviso)
        suyo.area.value = listo.texto
        traducido = espanol.area.value
        suyo.crecer()
        falla.textContent = ""
        revisar()
      } catch (error) {
        falla.textContent = error.message
      }
      pasar.disabled = false
    }, "ea-fuerte")
    // Sin traducir el cambio, el cliente recibiría algo distinto de lo que se lee en español.
    const revisar = () => {
      const cambio = ajeno && espanol.area.value !== traducido
      enviar.hidden = cambio
      if (pasar) pasar.hidden = !cambio
    }
    espanol.area.addEventListener("input", revisar)
    revisar()
    const nodo = h("div", { className: "ea-redaccion", hidden: true },
      respuesta.porque.length ? h("div", { className: "ea-antes" }, h("strong", {}, "Antes de enviarla, revisa:"), h("ul", {}, respuesta.porque.map((uno) => h("li", {}, uno)))) : h("p", { className: "ea-tenue" }, "Todo sale de Epic y de la página: precios, horas y lo que incluye."),
      espanol.nodo, suyo && suyo.nodo,
      h("p", { className: "ea-tenue" }, `Le llega a ${correo}. Si confirma con todo claro, la reserva se crea sola.`),
      h("div", { className: "ea-pie" }, pasar, enviar, falla))
    return { nodo, abrir() { nodo.hidden = !nodo.hidden; if (!nodo.hidden) for (const uno of [espanol, suyo]) uno && uno.crecer() } }
  }

  /** Un cliente al que nadie le ha respondido, con lo que pidió y por dónde contestarle. */
  function filaCliente(una, pendiente, tours) {
    const agenda = pendiente?.abierta && agendarPara(pendiente, tours)
    const redaccion = una.respuesta && redaccionPara(una)
    const abrir = (nombre, href, clase = "") => h("a", { className: `ea-boton ${clase}`, href, target: "_blank", rel: "noopener" }, nombre)
    return h("div", { className: "ea-pedido", "data-cliente": una.ids.join(" ") }, h("div", { className: "ea-linea" },
      h("div", {}, avisado(una.desde, una.sono, una.avisos), h("strong", {}, una.cliente),
        h("p", {}, [una.tours.join(", "), una.fechas.map(fechaLarga).join(" o "), una.personas && `${una.personas} pax`].filter(Boolean).join(", ")),
        una.escribio && h("p", { className: "ea-mensaje" }, una.escribio),
        h("p", { className: "ea-tenue" }, [una.hotel, una.telefono, una.correo].filter(Boolean).join(", ")), una.motivos.filter(Boolean).map((motivo) => h("p", { className: "ea-aviso" }, motivo))),
      h("span", { className: "ea-opciones" }, redaccion && boton("Ver la respuesta", redaccion.abrir, "ea-fuerte"), agenda && boton("Agendar", agenda.abrir), una.respuesta?.sinEntradas && h("a", { className: "ea-boton ea-fuerte", href: "/asistente?auditoria" }, "¿Hay entradas?"), una.whatsapp && abrir("WhatsApp", `https://wa.me/${una.whatsapp}`), abrir("Abrir el correo", `https://mail.google.com/mail/#all/${una.id}`),
        boton("Pasar al chat", () => alChat(una.texto)), accion("Ya le respondí", "atender", () => ({ id: una.id }), pintarControl))), redaccion && redaccion.nodo, agenda && agenda.nodo)
  }
  let clientePorMostrar = new URLSearchParams(location.search).get("control")

  function pintarControl({ problemas, esperan, gmail, solicitudes, sinAgendar, semana, solo, confirma, dueno }) {
    const suyo = (una) => sinAgendar.clientes.find(({ ids }) => ids.some((id) => una.ids.includes(id)))
    const enEspera = new Set(esperan.map(suyo))
    const restan = sinAgendar.clientes.filter((una) => !enEspera.has(una))
    vistaControl.replaceChildren(
      ...(gmail.falla ? [h("section", { className: "ea-tarjeta ea-seccion" }, h("header", {}, h("h2", { className: "ea-falla" }, "Epic no puede leer Gmail"), h("p", {}, `Falla desde el ${momento(gmail.falla.desde)}. Lo que pidan por la página no entra hasta que se vuelva a conectar. Revisa el correo a mano.`)))] : []),
      seccion(esperan.length ? `Clientes sin responder: ${esperan.length}` : "Clientes sin responder", esperan.length ? "El que más espera va primero. Suena en tu teléfono hasta que alguien le responda. Si contestas por correo, sale solo de esta lista." : "Todos los clientes tienen respuesta.",
        esperan.map((una) => filaCliente(una, suyo(una), sinAgendar.tours)),
        h("div", { className: "ea-linea" },
          h("p", {}, confirma ? "Confirmaciones automáticas encendidas: cuando un cliente acepta tour, fecha, hora y precio, el agente le confirma. Los parques nacionales esperan a que digas si hay entradas." : "Confirmaciones automáticas apagadas."),
          dueno && h("span", {}, accion(confirma ? "Apagar confirmaciones" : "Encender confirmaciones", "ajuste", () => confirma || confirm("El agente le confirma solo al cliente que ya aceptó todo. Los parques nacionales siguen esperando tu respuesta. ¿Encender?") ? { confirma: !confirma } : null, pintarControl))),
        h("div", { className: "ea-linea" },
          h("p", {}, solo ? "Respuestas automáticas encendidas: el agente contesta solo cuando conoce el tour, el precio y la hora. Lo dudoso te lo deja aquí." : "Respuestas automáticas a clientes nuevos apagadas: no les llega nada hasta que toques Enviar."),
          dueno && h("span", {}, accion(solo ? "Apagar respuestas automáticas" : "Encender respuestas automáticas", "ajuste", () => solo || confirm("Desde ahora el agente les va a contestar solo a los clientes nuevos, sin que veas el correo antes. ¿Encender?") ? { solo: !solo } : null, pintarControl)))),
      seccion("Reservas por corregir", problemas.length ? "Toca Corregir y el chat abre con la frase lista." : "Todo está en orden en las reservas próximas.",
        problemas.map((uno) => h("div", { className: "ea-linea" },
          h("div", {}, h("strong", {}, `${uno.codigo}, ${uno.cliente}`), h("p", { className: "ea-tenue" }, `${uno.tour}, ${fechaLarga(uno.fecha)}${uno.hora ? `, ${uno.hora}` : ""}`), h("p", {}, uno.texto)),
          boton("Corregir", () => alChat(uno.pedir), "ea-chico")))),
      seccion("Ya respondidas, sin registrar en Epic", restan.length ? "Les falta un dato o necesitan que alguien decida." : "No queda ninguna por registrar.",
        restan.map((una) => filaSolicitud(una, sinAgendar.tours, solicitudes.filter(({ id }) => una.ids.includes(id))))),
      seccion("Cierre de la semana pasada", null, h("div", { className: "ea-suyo ea-cierre" }, bloque(semana))),
    )
    if (clientePorMostrar) vistaControl.querySelector(`[data-cliente~="${CSS.escape(clientePorMostrar)}"]`)?.scrollIntoView({ block: "center" })
    clientePorMostrar = null
  }
  const abrirVista = async (vista, ruta, pintarVista) => {
    if (!vista.children.length) vista.replaceChildren(h("p", { className: "ea-vacio ea-pensando" }, "Cargando…"))
    try {
      pintarVista(await pedir(ruta))
    } catch (error) {
      vista.replaceChildren(h("p", { className: "ea-vacio ea-falla" }, error.message))
    }
  }

  // ------------------------------------------------------------- Precios

  const vistaPrecios = h("div", { className: "ea-hoja" })
  const usd = (cents) => `US$${cents % 100 ? (cents / 100).toFixed(2) : cents / 100}`
  const conIva = (cents) => usd(cents + Math.round(cents * 0.13))

  function filaPrecio(uno, dueno) {
    const suma = h("strong", {}, conIva(uno.precio))
    const entrada = h("input", { value: uno.precio / 100, inputMode: "decimal", disabled: !dueno, "aria-label": `Precio de ${uno.nombre} por persona, sin impuesto` })
    const mandar = (precio) => ({ tour: uno.id, visto: uno.precio, precio })
    const [guardar, falla] = accion("Guardar", "precio", () => mandar(entrada.value), pintarPrecios, "ea-fuerte ea-chico")
    guardar.hidden = true
    entrada.addEventListener("input", () => {
      const cents = Math.round(Number(entrada.value.replace(",", ".")) * 100)
      guardar.hidden = cents === uno.precio
      suma.textContent = cents > 0 ? conIva(cents) : ""
    })
    const distinta = uno.web?.cents && uno.web.cents !== uno.precio
    return h("article", { className: "ea-precio" },
      h("div", {}, h("h3", {}, uno.nombre), uno.incluye.length > 0 && h("p", { className: "ea-tenue" }, `Incluye ${uno.incluye.join(", ")} y transporte.`)),
      h("div", { className: "ea-cifras" },
        uno.cambiado && h("p", {}, h("span", { className: "ea-tenue" }, "Antes"), h("s", {}, uno.antes ? usd(uno.antes) : "Sin precio")),
        h("label", {}, h("span", { className: "ea-tenue" }, "Por persona, US$"), entrada),
        h("p", {}, h("span", { className: "ea-tenue" }, "Con el 13%"), suma)),
      h("div", { className: "ea-opciones" }, guardar, falla,
        dueno && uno.antes > 0 && accion(`Volver a ${usd(uno.antes)}`, "precio", () => mandar(uno.antes / 100), pintarPrecios, "ea-chico"),
        uno.web && h("a", { className: "ea-boton ea-chico", href: uno.web.es, target: "_blank", rel: "noopener" }, "Ver en la página"),
        uno.web && h("a", { className: "ea-boton ea-chico", href: uno.web.en, target: "_blank", rel: "noopener" }, "En inglés")),
      h("p", { className: distinta ? "ea-falla" : "ea-tenue" }, !uno.web ? "No está en la página web." : !uno.web.cents ? "No pude leer el precio de la página." : distinta ? `La página dice ${usd(uno.web.cents)}. Falta cambiarla.` : `La página dice lo mismo: ${usd(uno.web.cents)} más 13%.`))
  }

  function pintarPrecios({ precios, dueno }) {
    const grupo = (titulo, explica, unos) => unos.length > 0 && seccion(titulo, explica, unos.map((uno) => filaPrecio(uno, dueno)))
    const enPagina = ({ web, incluye }) => web || incluye.length
    vistaPrecios.replaceChildren(...[
      grupo("Precios por persona", "Sin el 13% de impuesto, que se suma aparte. Lo que guardes aquí lo usan Epic y el agente de inmediato. La página web no cambia sola: pídemelo en el chat de Claude.", precios.filter(enPagina)),
      grupo("Otros tours con precio", "No están en la página web.", precios.filter((uno) => !enPagina(uno))),
      h("p", { className: "ea-tenue" }, "Las reservas que ya existen y las tarifas de los hoteles no cambian."),
    ].filter(Boolean))
  }

  // ---------------------------------------------------------- Ingresadas

  const vistaIngresadas = h("div", { className: "ea-hoja" })
  const MEDIOS = { hotel: "Enlace del hotel", epic: "Formulario de Epic", chat: "Chat del agente", web: "Página web", whatsapp: "WhatsApp" }
  const PERIODOS = [["Hoy", 1], ["Últimos 7 días", 7], ["Últimos 30 días", 30], ["Todas", 0]]
  const verPor = { dias: 7, medio: "", texto: "" }
  const horaDe = (ms) => new Date(ms).toLocaleTimeString("es-CR", { hour: "numeric", minute: "2-digit", timeZone: "America/Costa_Rica" })
  const diaDe = (ms) => new Date(ms - 6 * 3600000).toISOString().slice(0, 10)
  const plano = (texto) => texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  const quienFue = ({ quien, medio }) => quien ?? { web: "El cliente", whatsapp: "Recepcionista automático" }[medio] ?? "Sin nombre guardado"

  function filaIngresada(una) {
    const nombre = quienFue(una)
    const situacion = una.cancelada ? "Cancelada" : una.medio !== "hotel" ? "Confirmada" : una.recibida ? `Aprobada por ${una.por ?? "Epic"}` : "Por aprobar"
    return h("a", { className: "ea-ingreso", href: `/reservas/${una.id}/editar` },
      h("p", {}, h("span", { className: "ea-tenue" }, "Ingresó "), h("strong", { className: "ea-numero" }, horaDe(una.ingresada))),
      h("div", {}, h("strong", {}, `${una.cliente}, ${una.personas} pax`), h("p", {}, [una.tour ?? "Sin tour", fechaLarga(una.fecha), una.hora].filter(Boolean).join(", ")), h("p", { className: "ea-tenue" }, [una.codigo, una.hotel].filter(Boolean).join(", "))),
      h("div", { className: "ea-quien" }, h("span", { className: "ea-cara", "aria-hidden": "true" }, una.quien ? una.quien.split(/\s+/).slice(0, 2).map(([letra]) => letra.toUpperCase()).join("") : "?"), h("div", {}, h("strong", {}, nombre), h("p", { className: "ea-tenue" }, MEDIOS[una.medio]))),
      h("span", { className: una.cancelada ? "ea-falla" : situacion === "Por aprobar" ? "ea-aviso" : "ea-tenue" }, situacion))
  }

  const dicho = (fecha, hora) => `${fechaLarga(fecha)}${hora ? `, ${horaCorta(hora)}` : ""}`
  const horaCorta = (hora) => new Date(`2000-01-01T${hora}:00Z`).toLocaleTimeString("es-CR", { hour: "numeric", minute: "2-digit", timeZone: "UTC" })
  const verCorreo = (id) => h("a", { className: "ea-boton ea-chico", href: `https://mail.google.com/mail/#all/${id}`, target: "_blank", rel: "noopener" }, "Ver el correo")

  /** El formulario para agendar a un cliente con el dato que faltaba. */
  function agendarPara(una, tours) {
    const campo = (nombre, control) => h("label", {}, h("span", {}, nombre), control)
    const abiertos = una.pedidos.filter(({ hecha, pasada }) => !hecha && !pasada)
    const filas = (abiertos.length ? abiertos : [{}]).map((uno) => {
      const tour = elegir("Tour", tours, uno.tour ?? "", () => {}, "Elige el tour")
      const fecha = h("input", { type: "date", min: hoyEnCostaRica(), value: uno.fecha ?? "" })
      const hora = h("input", { type: "time", value: uno.hora ?? "" })
      const personas = h("input", { type: "number", min: 1, max: 200, inputMode: "numeric", value: uno.personas ?? "" })
      const nodo = h("div", { className: "ea-agendar" }, campo("Tour", tour), campo("Fecha", fecha), campo("Hora", hora), campo("Personas", personas),
        abiertos.length > 1 && boton("Quitar", () => { filas.splice(filas.indexOf(fila), 1); nodo.remove() }, "ea-chico"))
      const fila = { nodo, leer: () => ({ tour: tour.value, fecha: fecha.value, hora: hora.value, personas: personas.value }) }
      return fila
    })
    const nodo = h("div", { hidden: true }, filas.map((fila) => fila.nodo),
      h("div", { className: "ea-pie" }, accion("Agendar en Epic", "agendar", () => ({ id: una.id, pedidos: filas.map(({ leer }) => leer()) }), pintarControl, "ea-fuerte"), h("span", { className: "ea-tenue" }, "No se le escribe al cliente.")))
    return { nodo, abrir: () => { nodo.hidden = !nodo.hidden } }
  }

  // ----------------------------------------------------------- Auditoría

  const vistaAuditoria = h("div", { className: "ea-hoja" })
  const lineasAbiertas = new Set()
  const ESTADOS = { deshecha: "Cancelada", eliminada: "Eliminada" }

  function filaAuditoria(una, dueno) {
    const aviso = una.entradas ? "Falta confirmar entradas" : una.aprobar ? (una.parque ? "¿Hay entradas? Por aprobar" : "Por aprobar") : null
    const fila = h("details", { className: "ea-envio ea-registro", open: una.entradas || lineasAbiertas.has(una.id), ontoggle: () => lineasAbiertas[fila.open ? "add" : "delete"](una.id) },
      h("summary", {}, h("strong", {}, `${una.personas} pax, ${una.tour ?? "Sin tour"}`), h("span", {}, `${una.origen}, ${una.correo ? una.cliente : una.por}`), h("span", { className: "ea-tenue" }, momento(una.cuando)),
        aviso ? h("span", { className: "ea-aviso" }, aviso) : ESTADOS[una.estado] && h("span", { className: "ea-falla" }, ESTADOS[una.estado])),
      h("div", { className: "ea-linea" },
        h("p", {}, `${[una.cliente, dicho(una.fecha, una.hora), una.codigo].join(", ")}.`, una.empresa && ` ${una.empresa}.`, una.correo && una.por && ` La agendó ${una.por}.`),
        h("span", { className: "ea-opciones" },
          una.entradas && dueno && [accion("Sí hay entradas", "cupo", () => confirm(`¿Hay ${una.personas} entradas del parque para el ${fechaLarga(una.fecha)}? Al cliente se le puede confirmar.`) ? { reserva: una.id, hay: true } : null, pintarAuditoria, "ea-fuerte ea-chico"), accion("No hay", "cupo", () => confirm(`¿No hay entradas? La reserva ${una.codigo} queda cancelada en Epic.`) ? { reserva: una.id, hay: false } : null, pintarAuditoria, "ea-chico")],
          una.aprobar && h("a", { className: "ea-boton ea-chico", href: `/asistente?hoteles=${una.id}` }, "Aprobar"),
          una.estado !== "eliminada" && h("a", { className: "ea-boton ea-chico", href: `/reservas/${una.id}/editar` }, "Abrir la reserva"), una.correo && verCorreo(una.correo),
          una.correo && una.estado === "agregada" && !una.entradas && accion("Deshacer", "agregada", () => confirm(`¿Deshacer la reserva ${una.codigo} de ${una.cliente}? Queda cancelada en Epic y la puedes volver a poner.`) ? { reserva: una.id } : null, pintarAuditoria, "ea-chico"),
          una.correo && una.estado === "deshecha" && accion("Volver a ponerla", "agregada", () => ({ reserva: una.id, volver: true }), pintarAuditoria, "ea-chico"))))
    return fila
  }

  const pintarAuditoria = ({ lineas, dueno }) => vistaAuditoria.replaceChildren(seccion("Auditoría", lineas.length ? "Cada reserva que entró por la página o por un hotel, y cuándo se agregó." : "Todavía no ha entrado ninguna reserva por la página ni por un hotel.", lineas.map((una) => filaAuditoria(una, dueno))))

  function pintarIngresadas({ reservas, completa }) {
    const resultado = h("div", { className: "ea-dias" })
    const medios = h("div", { className: "ea-opciones" })
    const pintar = () => {
      const desde = verPor.dias && mover(hoyEnCostaRica(), 1 - verPor.dias)
      const palabras = plano(verPor.texto).split(/\s+/).filter(Boolean)
      const delPeriodo = reservas.filter((una) => {
        const todo = plano([una.cliente, una.codigo, una.hotel, una.tour, quienFue(una)].join(" "))
        return (!desde || diaDe(una.ingresada) >= desde) && palabras.every((palabra) => todo.includes(palabra))
      })
      const hay = Object.keys(MEDIOS).filter((medio) => medio === verPor.medio || delPeriodo.some((una) => una.medio === medio))
      medios.replaceChildren(...["", ...hay].map((medio) => h("button", { type: "button", className: "ea-boton ea-chico ea-filtro", "aria-pressed": String(verPor.medio === medio), onclick: () => { verPor.medio = medio; pintar() } },
        medio ? MEDIOS[medio] : "Todas", h("span", { className: "ea-tenue" }, String(delPeriodo.filter((una) => !medio || una.medio === medio).length)))))
      const filas = delPeriodo.filter(({ medio }) => !verPor.medio || medio === verPor.medio)
      const dias = [...new Set(filas.map(({ ingresada }) => diaDe(ingresada)))]
      resultado.replaceChildren(...dias.map((dia) => {
        const suyas = filas.filter(({ ingresada }) => diaDe(ingresada) === dia)
        return h("section", { className: "ea-dia" },
          h("h2", {}, dia === hoyEnCostaRica() ? "Hoy" : fechaLarga(dia), h("span", { className: "ea-tenue" }, ` ${cuenta(suyas.length, "reserva", "reservas")}, ${suyas.reduce((suma, { personas }) => suma + personas, 0)} pax`)),
          h("div", { className: "ea-tarjeta" }, suyas.map(filaIngresada)))
      }))
      if (!dias.length) resultado.append(h("p", { className: "ea-tarjeta ea-vacio" }, palabras.length ? "No hay reservas con esa búsqueda en este período." : "No entraron reservas en este período."))
      if (!completa && !verPor.dias) resultado.append(h("p", { className: "ea-tenue" }, `Se muestran las ${reservas.length} más recientes.`))
    }
    vistaIngresadas.replaceChildren(
      h("div", { className: "ea-barra" },
        h("input", { type: "search", value: verPor.texto, placeholder: "Buscar persona, huésped o código", "aria-label": "Buscar una reserva ingresada", oninput: (evento) => { verPor.texto = evento.target.value; pintar() } }),
        h("select", { "aria-label": "Período", onchange: (evento) => { verPor.dias = Number(evento.target.value); pintar() } }, PERIODOS.map(([nombre, dias]) => h("option", { value: dias, selected: dias === verPor.dias }, nombre)))),
      medios, resultado)
    pintar()
  }

  // ------------------------------------------------------------ Eliminar

  const vistaEliminar = h("div", { className: "ea-hoja" })
  const MAXIMO_VISIBLES = 25
  let buscada = ""
  const datosReserva = (una) => [
    h("strong", {}, `${una.cliente}, ${una.personas} pax`),
    h("p", {}, [una.tour ?? "Sin tour", `${fechaLarga(una.fecha)} de ${una.fecha.slice(0, 4)}`, una.hora ?? "sin hora"].join(", ")),
    h("p", { className: "ea-tenue" }, [una.codigo, una.hotel, una.cancelada && "cancelada"].filter(Boolean).join(", ")),
  ]

  /** Dos toques: el primero muestra qué pasa al eliminarla, el segundo la elimina. */
  function filaEliminar(una, alTerminar) {
    const confirmar = h("div", { className: "ea-pie", hidden: true },
      h("div", { className: "ea-pregunta" }, h("strong", {}, `¿Eliminar ${una.codigo}, ${una.cliente}?`), una.avisos.map((aviso) => h("p", { className: "ea-aviso" }, aviso))),
      accion("Sí, eliminar", "eliminar", () => ({ reserva: una.id }), alTerminar, "ea-peligro"),
      boton("No", () => { confirmar.hidden = true; abrir.hidden = false; abrir.focus() }))
    const abrir = boton("Eliminar", () => { confirmar.hidden = false; abrir.hidden = true; confirmar.scrollIntoView({ block: "nearest" }) }, "ea-chico")
    abrir.setAttribute("aria-label", `Eliminar ${una.codigo}, ${una.cliente}`)
    return h("div", { className: "ea-pedido" }, h("div", { className: "ea-linea" }, h("div", {}, datosReserva(una)), abrir), confirmar)
  }

  function pintarEliminar({ reservas, eliminadas, texto }) {
    if (texto) buscada = ""
    const lista = h("div", {})
    const pintar = () => {
      const palabras = plano(buscada).split(/\s+/).filter(Boolean)
      const filas = reservas.filter((una) => {
        const todo = plano([una.cliente, una.codigo, una.hotel, una.tour, una.fecha, fechaLarga(una.fecha)].join(" "))
        return palabras.every((palabra) => todo.includes(palabra))
      })
      lista.replaceChildren(...filas.slice(0, MAXIMO_VISIBLES).map((una) => filaEliminar(una, pintarEliminar)))
      if (!filas.length) lista.append(h("p", { className: "ea-vacio" }, "No hay reservas con esa búsqueda."))
      if (filas.length > MAXIMO_VISIBLES) lista.append(h("p", { className: "ea-tenue ea-resto" }, `Hay ${filas.length}. Escribe el cliente, el código o la fecha para encontrar la tuya.`))
    }
    vistaEliminar.replaceChildren(
      ...(texto ? [h("p", { className: "ea-tarjeta ea-listo", role: "status" }, texto)] : []),
      seccion("Eliminar una reserva", "Sale de Epic, de los reportes y de las cuentas. Si el cliente canceló, mejor cancélala, así queda en el historial.",
        h("div", { className: "ea-pie" }, h("input", { type: "search", value: buscada, placeholder: "Buscar cliente, código, hotel o fecha", "aria-label": "Buscar la reserva que quieres eliminar", oninput: (evento) => { buscada = evento.target.value; pintar() } })),
        lista),
      seccion("Eliminadas", eliminadas.length ? "Se pueden recuperar durante 30 días. Después se borran para siempre." : "Cuando elimines una, queda aquí 30 días por si la quieres recuperar.",
        eliminadas.map((una) => h("div", { className: "ea-linea" },
          h("div", {}, datosReserva(una), h("p", { className: "ea-tenue" }, `La eliminó ${una.usuario}, ${momento(una.eliminada)}. Se puede recuperar hasta el ${fechaLarga(una.hasta)}.`)),
          accion("Recuperar", "eliminar", () => ({ reserva: una.id, recuperar: true }), pintarEliminar, "ea-chico")))),
    )
    pintar()
  }

  /** En el chat: las mismas filas, con la misma confirmación. */
  function eliminarEnChat(ids) {
    const caja = h("div", { className: "ea-propuesta" }, h("p", { className: "ea-cambio ea-pensando" }, "Buscando la reserva…"))
    pedir("eliminar").then(({ reservas }) => {
      caja.replaceChildren(...reservas.filter(({ id }) => ids.includes(id)).map((una) => {
        const fila = filaEliminar(una, ({ texto }) => {
          fila.replaceWith(h("div", { className: "ea-linea" }, h("p", { role: "status" }, texto), boton("Ver eliminadas", () => mostrar("eliminar"), "ea-chico")))
          conversacion.push({ rol: "agente", texto })
        })
        return fila
      }))
    }).catch((error) => caja.replaceChildren(h("p", { className: "ea-cambio ea-falla" }, error.message)))
    return caja
  }

  // En las páginas de Epic: un botón en cada fila de Reservas, en la ficha de una reserva y al editarla.

  const BASURERO = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/></svg>'

  /** Pregunta en una ventana y, al terminar, vuelve a cargar la lista para que ya no salga. */
  async function preguntarEliminar(cual) {
    const ventanaBorrar = h("dialog", { className: "ea ea-ventana", "aria-label": "Eliminar reserva" }, h("p", { className: "ea-pensando" }, "Buscando la reserva…"))
    const cerrar = boton("No", () => ventanaBorrar.close())
    const volver = () => (location.pathname.endsWith("/editar") ? location.assign("/reservas") : location.reload())
    ventanaBorrar.addEventListener("close", () => ventanaBorrar.remove())
    document.body.append(ventanaBorrar)
    ventanaBorrar.showModal()
    try {
      const una = (await pedir("eliminar")).reservas.find(cual)
      if (!una) throw new Error("Esa reserva ya no está en Epic.")
      ventanaBorrar.replaceChildren(
        h("h2", {}, `¿Eliminar ${una.codigo}?`), h("div", {}, datosReserva(una)),
        h("p", {}, "Sale de Epic, de los reportes y de las cuentas. La puedes recuperar durante 30 días."),
        ...una.avisos.map((aviso) => h("p", { className: "ea-aviso" }, aviso)),
        h("div", { className: "ea-opciones" }, accion("Sí, eliminar", "eliminar", () => ({ reserva: una.id }), ({ texto }) => {
          ventanaBorrar.addEventListener("close", volver)
          ventanaBorrar.replaceChildren(h("h2", {}, "Reserva eliminada"), h("p", { role: "status" }, texto),
            h("div", { className: "ea-opciones" }, boton("Listo", () => ventanaBorrar.close(), "ea-fuerte"),
              accion("Recuperarla", "eliminar", () => ({ reserva: una.id, recuperar: true }), () => ventanaBorrar.close())))
        }, "ea-peligro"), cerrar))
    } catch (error) {
      ventanaBorrar.replaceChildren(h("p", { className: "ea-falla" }, error.message), h("div", { className: "ea-opciones" }, cerrar))
    }
  }

  /** La fila entera abre la reserva: el toque en el botón no debe llegarle. */
  function botonBorrar(etiqueta, dentro, cual) {
    const abrir = (evento) => {
      if (evento.type === "keydown" && !["Enter", " "].includes(evento.key)) return
      evento.preventDefault()
      evento.stopPropagation()
      preguntarEliminar(cual)
    }
    const control = h(dentro ? "span" : "button", { className: "ea-borrar", role: "button", tabIndex: 0, title: "Eliminar", "aria-label": etiqueta, onclick: abrir, onkeydown: abrir })
    if (!dentro) control.type = "button"
    control.innerHTML = `${BASURERO}<span>Eliminar</span>`
    return control
  }

  const ORIGEN = {
    hotel: ({ quien, hotel, empresa }) => `Enviada por ${quien}, ${hotel ? `recepción de ${hotel}` : empresa ?? "enlace general"}`,
    web: ({ cliente }) => `Pedida por ${cliente}, Página (Gmail)`,
    whatsapp: () => "Ingresada por el recepcionista automático, WhatsApp",
    chat: ({ quien }) => quien && `Ingresada por ${quien}, chat del agente`,
    epic: ({ quien }) => quien && `Ingresada por ${quien}, formulario de Epic`,
  }
  /** Una línea con quién envió la reserva y a qué hora, al final del encabezado de Epic. */
  async function ponerOrigen(lugar, busca) {
    const clave = String(new URLSearchParams(busca))
    const puesta = lugar.querySelector(":scope > .ea-origen")
    if (puesta?.dataset.reserva === clave) return
    puesta?.remove()
    const linea = h("p", { className: "ea-origen", "data-reserva": clave })
    lugar.append(linea)
    const { origen } = await pedir(`origen?${clave}`).catch(() => ({}))
    if (origen) linea.textContent = `${ORIGEN[origen.medio](origen) || "No se guardó quién la ingresó"} · ${momento(origen.cuando)}`
  }

  let revision = null
  /** Espera a que React termine de dibujar: un nodo ajeno antes de tiempo la haría empezar de nuevo. */
  function revisarReservas() {
    if (revision) return
    revision = setTimeout(() => {
      revision = null
      const [, abierta] = /^\/reservas\/([^/]+)\/editar$/.exec(location.pathname) ?? []
      const esCodigo = (nodo) => /^[A-Z]+\d+$/.test(nodo.textContent.trim())
      const deReact = (nodo) => Object.keys(nodo).some((clave) => clave.startsWith("__react"))
      const lista = (nodo) => nodo && !nodo.querySelector(":scope > .ea-borrar") && Object.keys(nodo.lastElementChild ?? {}).some((clave) => clave.startsWith("__reactFiber"))
      if (abierta) {
        for (const flecha of document.querySelectorAll('main button[aria-label="Volver a reservas"]'))
          if (lista(flecha.parentElement)) flecha.parentElement.append(botonBorrar("Eliminar esta reserva", false, ({ id }) => id === decodeURIComponent(abierta)))
        for (const titulo of document.querySelectorAll("main h1")) if (deReact(titulo)) ponerOrigen(titulo.parentElement, { id: decodeURIComponent(abierta) })
        return
      }
      // La ficha que se abre al tocar una reserva, aquí y en Hoy.
      for (const pie of document.querySelectorAll('[data-slot="sheet-content"] [data-slot="sheet-footer"]')) {
        const codigo = [...pie.parentElement.querySelectorAll("span.tabular-nums")].find(esCodigo)?.textContent.trim()
        if (codigo && pie.textContent.includes("Editar reserva") && lista(pie)) pie.append(botonBorrar(`Eliminar ${codigo}`, false, (una) => una.codigo === codigo))
        const encabezado = codigo && pie.parentElement.querySelector('[data-slot="sheet-header"]')
        if (encabezado && deReact(encabezado)) ponerOrigen(encabezado, { codigo })
      }
      if (location.pathname !== "/reservas") return
      const vecino = document.querySelector('main a[href="/reservas/recepcionista"]')
      if (vecino && !document.querySelector(".ea-a-auditoria") && deReact(vecino))
        vecino.before(h("a", { className: `${vecino.className} ea-a-auditoria`, href: "/asistente?auditoria" }, "Auditoría"))
      for (const etiqueta of document.querySelectorAll("main span.tabular-nums")) {
        if (!esCodigo(etiqueta)) continue
        const codigo = etiqueta.textContent.trim()
        const fila = etiqueta.closest("tr")
        const lugar = fila ? fila.lastElementChild : etiqueta.closest("button")?.firstElementChild?.lastElementChild
        if (lista(lugar)) lugar.insertBefore(botonBorrar(`Eliminar ${codigo}`, true, (una) => una.codigo === codigo), lugar.lastElementChild)
      }
    }, 250)
  }

  // ------------------------------------------------------------- Hoteles

  const vistaHoteles = h("div", { className: "ea-hoja" })
  const RECIBO = { enviada: "Nueva", recibida: "Aprobada", cancelada: "Cancelada" }
  const enlaceDe = ({ codigo, hotel, general }) => `${location.origin}/h/${general ? "reservas" : hotel.normalize("NFD").replace(/[^a-z0-9]+/gi, (signos) => (/^[\u0300-\u036f]+$/.test(signos) ? "" : "-")).replace(/^-|-$/g, "").toLowerCase() || "hotel"}/${codigo}`

  const espera = (ms) => {
    const minutos = Math.max(0, Math.round((Date.now() - ms) / 60000))
    return minutos < 1 ? "Acaba de entrar" : `Espera hace ${minutos < 60 ? `${minutos} min` : minutos < 1440 ? cuenta(Math.floor(minutos / 60), "hora", "horas") : cuenta(Math.floor(minutos / 1440), "día", "días")}`
  }
  const tardo = (ms) => ms < 60000 ? "menos de 1 min" : ms < 3600000 ? `${Math.round(ms / 60000)} min` : cuenta(Math.round(ms / 3600000), "hora", "horas")
  const avisado = (desde, ultimo, veces) => h("p", { className: "ea-espera" }, `${espera(desde)}.${ultimo ? ` ${veces > 1 ? `${veces} avisos, el último ${momento(ultimo)}` : `Aviso ${momento(ultimo)}`}` : ""}`)

  function filaPedido(uno) {
    const motivo = h("input", { "aria-label": "Motivo para el hotel", placeholder: "Motivo, por ejemplo: ese día no hay cupo", maxLength: 300 })
    const rechazo = h("div", { className: "ea-pie", hidden: true }, motivo, accion("Cancelar la reserva y avisar", "recibida", () => ({ reserva: uno.id, motivo: motivo.value }), pintarHoteles))
    const nueva = uno.estado === "enviada"
    const consulta = nueva && uno.consulta
    const otra = h("input", { type: "time", "aria-label": "Hora que propones" })
    const propuesta = h("div", { className: "ea-pie", hidden: true }, otra, accion("Proponer esa hora", "recibida", () => ({ reserva: uno.id, hora: otra.value }), pintarHoteles))
    const parque = nueva && /^manuel\b|corcovado/i.test(uno.tour ?? "")
    return h("div", { className: "ea-pedido", "data-reserva": uno.id }, h("div", { className: "ea-linea" },
      h("div", {}, nueva && avisado(uno.enviada, uno.avisada, uno.avisos), h("strong", {}, nueva ? `${consulta ? "Consulta de hora" : "Reserva"} de ${uno.hotel}: ${uno.cliente}, ${uno.personas} pax` : `${uno.hotel}: ${uno.cliente}, ${uno.personas} pax`),
        h("p", {}, `${uno.tour ?? "Sin tour"}, ${fechaLarga(uno.fecha)}, ${uno.hora ?? "sin hora"}`),
        h("p", { className: "ea-tenue" }, [uno.codigo, uno.habitacion && `${uno.general ? "recoger en" : "habitación"} ${uno.habitacion}`, uno.saldo !== null && `saldo $${uno.saldo}`, uno.pasaportes > 0 && `${uno.pasaportes} de ${uno.personas} pasaportes`, `la envió ${uno.recepcionista} el ${momento(uno.enviada)}`].filter(Boolean).join(", ")), uno.aviso && h("p", { className: "ea-aviso" }, uno.aviso), parque && h("p", { className: "ea-aviso" }, "Parque nacional: apruébala solo si hay entradas."), nueva && uno.propuesta && h("p", { className: "ea-aviso" }, `Falta que el hotel acepte las ${horaCorta(uno.propuesta)}`)),
      nueva
        ? h("span", { className: "ea-opciones" }, accion(`${parque ? "Sí hay entradas, aprobar" : "Aprobar"}${consulta ? ` a las ${horaCorta(uno.hora)}` : ""}`, "recibida", () => ({ reserva: uno.id }), pintarHoteles, "ea-fuerte"), consulta && boton("Proponer otra hora", () => { propuesta.hidden = false; otra.focus() }), boton("No se puede", () => { rechazo.hidden = false; motivo.focus() }))
        : h("span", { className: "ea-tenue" }, uno.recibida ? `${uno.estado === "cancelada" ? "Cancelada" : "Aprobada"} por ${uno.por ?? "Epic"} en ${tardo(uno.recibida - uno.enviada)}` : RECIBO[uno.estado])), propuesta, rechazo)
  }

  function filaCambio(una) {
    const cancela = una.tipo === "cancelar", mensaje = una.tipo === "mensaje"
    const motivo = h("input", { "aria-label": mensaje ? "Respuesta para el hotel" : "Motivo para el hotel", placeholder: mensaje ? "Tu respuesta para el hotel" : "Motivo, por ejemplo: ese día no hay cupo", maxLength: 300 })
    const rechazo = h("div", { className: "ea-pie", hidden: !mensaje }, motivo, accion("Responder al hotel", "solicitud", () => ({ id: una.id, motivo: motivo.value }), pintarHoteles))
    return h("div", { className: "ea-pedido", "data-reserva": una.reserva }, h("div", { className: "ea-linea" },
      h("div", { className: "ea-cambio-pedido" }, avisado(una.enviada, una.avisada, una.avisosEnviados), h("strong", {}, mensaje ? `${una.hotel} escribe sobre ${una.cliente}, ${una.personas} pax` : `${una.hotel} pide ${cancela ? "cancelar" : "cambiar"}: ${una.cliente}`),
        h("p", { className: "ea-tenue" }, `${una.codigo}, ${una.tour ?? "sin tour"}, ${fechaLarga(una.fecha)}, ${una.hora ?? "sin hora"}. ${mensaje ? "Escribió" : "Lo pidió"} ${una.quien}, ${momento(una.enviada)}`),
        mensaje ? h("p", { className: "ea-mensaje" }, una.lineas[0].despues) : detalle(una.lineas), una.avisos.map((aviso) => h("p", { className: "ea-aviso" }, aviso))),
      h("span", { className: "ea-opciones" }, mensaje ? accion("Visto", "solicitud", () => ({ id: una.id }), pintarHoteles) : [accion(cancela ? "Aprobar la cancelación" : "Aprobar el cambio", "solicitud", () => ({ id: una.id }), pintarHoteles, "ea-fuerte"), boton("No se puede", () => { rechazo.hidden = false; motivo.focus() })])), rechazo)
  }

  let hotelVisto = "", porMostrar = new URLSearchParams(location.search).get("hoteles")

  /** A quién le suena, y una prueba para comprobarlo en el momento. */
  function tarjetaAvisos(suenan) {
    const estado = h("span", { role: "status", className: "ea-tenue" })
    const probar = boton("Probar el aviso", async () => {
      probar.disabled = true
      try {
        const respuesta = await pedir("avisos", { probar: true })
        if (respuesta.aviso) throw new Error(respuesta.aviso)
        estado.textContent = `Enviado a ${cuenta(respuesta.sonaron, "aparato", "aparatos")}.`
      } catch (error) {
        estado.textContent = error.message
      }
      probar.disabled = false
    })
    return seccion("Avisos en el teléfono", suenan.length
      ? `Le suenan a ${suenan.map(({ nombre, aparatos }) => `${nombre} (${cuenta(aparatos, "aparato", "aparatos")})`).join(", ")}. Cada aviso suena tres veces seguidas. Si nadie responde, vuelven a sonar a los 10 y a los 30 minutos. De noche esperan hasta las 6 a. m., salvo que la salida esté cerca.`
      : "Ningún teléfono tiene los avisos activos. Mientras tanto, solo llega el correo.",
    h("div", { className: "ea-pie" }, suenan.length > 0 && probar, avisosBoton.dataset.activos !== "si" && boton("Activar en este aparato", () => abrirAvisos(), suenan.length ? "" : "ea-fuerte"), estado))
  }

  /** Lo atendido, con un filtro por hotel que no vuelve a pedir nada. */
  function listaAtendidas(atendidas, conPedidos) {
    const lista = h("div", {})
    const pintar = () => {
      const visibles = atendidas.filter(({ hotel }) => !hotelVisto || hotel === hotelVisto)
      lista.replaceChildren(...(visibles.length ? visibles.map(filaPedido) : [h("p", { className: "ea-vacio" }, "Todavía no hay.")]))
    }
    const filtro = elegir("Ver un hotel", conPedidos.map((nombre) => ({ id: nombre, nombre })), hotelVisto, () => { hotelVisto = filtro.value; pintar() }, "Todos los hoteles")
    pintar()
    return seccion("Reservas ya respondidas", null, conPedidos.length > 1 && h("div", { className: "ea-pie" }, filtro), lista)
  }

  /** Con la sección abierta, lo nuevo aparece solo. No se toca nada si la persona está escribiendo. */
  const alDiaHoteles = setInterval(async () => {
    const ocupada = () => !vistaHoteles.isConnected || document.visibilityState !== "visible" || ventana.open || document.querySelector(".reloj") || [...vistaHoteles.querySelectorAll("input")].some((campo) => campo.value || campo === document.activeElement) || vistaHoteles.contains(document.activeElement) && document.activeElement.tagName === "SELECT" || vistaHoteles.querySelector("button:disabled")
    if (ocupada()) return
    const datos = await pedir("hoteles").catch(() => null)
    if (datos && !ocupada()) pintarHoteles(datos)
  }, 20000)

  function pintarHoteles({ pedidos, solicitudes, enlaces, hoteles, agentes, dueno, suenan }) {
    const nuevas = pedidos.filter(({ estado }) => estado === "enviada"), atendidas = pedidos.filter(({ estado }) => estado !== "enviada")
    const porAtender = [...solicitudes.map((una) => [una.enviada, filaCambio(una)]), ...nuevas.map((uno) => [uno.enviada, filaPedido(uno)])].sort(([a], [b]) => a - b).map(([, fila]) => fila)
    const alto = vistaHoteles.scrollTop
    const agente = elegir("Quién gana la comisión", agentes, "", () => {}, "Sin comisión")
    const hotel = elegir("Hotel", [{ id: "*", nombre: "Enlace general, para todos los demás" }, ...hoteles], "", () => { agente.value = hoteles.find(({ id }) => id === hotel.value)?.agente ?? "" }, "Escoge el hotel")
    vistaHoteles.replaceChildren(
      seccion(porAtender.length ? `Por atender: ${porAtender.length}` : "Por atender", porAtender.length ? "Lo que más espera va primero. Lo que respondas le llega al recepcionista." : "Todo está respondido. Lo que envíe un hotel aparece aquí y suena en el teléfono.", porAtender),
      tarjetaAvisos(suenan),
      ...(atendidas.length ? [listaAtendidas(atendidas, [...new Set(atendidas.map(({ hotel }) => hotel))].sort())] : []),
      seccion("Enlace de cada hotel", "Quien tenga el enlace de un hotel puede reservar y ver todas las reservas de ese hotel. Si lo apagas, deja de funcionar.",
        dueno && h("div", { className: "ea-pie" }, hotel, agente, accion("Crear enlace", "enlace", () => ({ hotel: hotel.value, agente: agente.value }), pintarHoteles, "ea-fuerte")),
        enlaces.map((uno) => {
          const url = enlaceDe(uno)
          return h("div", { className: "ea-linea" },
            h("div", {}, h("strong", {}, uno.hotel), h("p", { className: "ea-tenue" }, `${uno.general ? "Para hoteles, empresas y personas sin enlace propio. Cada quien ve solo lo que envió. " : ""}${uno.agente ? `Comisión para ${uno.agente}` : "Sin comisión"}, ${uno.enviadas ? `${cuenta(uno.enviadas, "reserva enviada", "reservas enviadas")}, la última el ${momento(uno.ultima).replace(/\.$/, "")}` : "todavía no ha enviado reservas"}${uno.tarda ? `. Epic responde en ${tardo(uno.tarda)}` : ""}. ${uno.aparatos ? `Avisos activos en ${cuenta(uno.aparatos, "aparato", "aparatos")}` : "Nadie ha activado los avisos ahí"}.`)),
            h("span", { className: "ea-opciones" },
              uno.activo ? [
                boton(navigator.share ? "Compartir" : "Copiar enlace", (evento) => (navigator.share ? navigator.share({ title: uno.general ? "Reservas Epic" : `Reservas Epic, ${uno.hotel}`, url }).catch(() => {}) : copiar(url, evento.currentTarget)), "ea-chico"),
                h("a", { className: "ea-boton ea-chico", href: url, target: "_blank", rel: "noreferrer" }, "Abrir"),
              ] : h("span", { className: "ea-tenue" }, "Apagado"),
              dueno && accion(uno.activo ? "Apagar" : "Encender", "enlace", () => ({ codigo: uno.codigo, activo: !uno.activo }), pintarHoteles, "ea-chico")))
        })),
    )
    vistaHoteles.scrollTop = alto
    // El aviso del teléfono abre justo en esa reserva.
    if (porMostrar) {
      const fila = vistaHoteles.querySelector(`[data-reserva="${CSS.escape(porMostrar)}"]`)
      porMostrar = null
      fila?.classList.add("ea-buscada")
      setTimeout(() => fila?.scrollIntoView({ block: "center" }), 60)
    }
  }

  // ---------------------------------------------------------------- Mapa

  const vistaMapa = h("div", { className: "ea-mapa" })
  const lienzo = h("div", { className: "ea-lienzo", role: "region", "aria-label": "Mapa de los grupos de hoy" })
  const listaGrupos = h("div", { className: "ea-grupos" })
  const MARCHA = { por_salir: "Por salir", en_camino: "En camino", tarde: "Va tarde", sin_noticias: "Sin noticias", en_tour: "En el tour", nadie: "No llegó nadie", terminado: "Terminado", sin_hora: "Sin hora" }
  const LEAFLET = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet"
  const alfileres = new Map()
  const abiertosMapa = new Set()
  let mapa = null
  let relojMapa = 0
  let ultimoMapa = null

  /** Senderos del Parque Nacional Manuel Antonio, de OpenStreetMap (licencia ODbL): puntos seguidos, en cienmilésimas de grado desde 9,37 y -84,16. */
  const SENDEROS = {
    "": ["1180,1818 5,-24 13,-26 17,-28", "961,1364 29,24 29,-3 72,48 29,3", "1224,1746 41,35 19,22 14,17 42,3 48,2 26,-47 47,-75 47,1 57,7 48,-40 8,-13 60,-74 52,-15 137,11 81,15 24,-14 34,-49 34,-18 53,-26 20,-32", "1181,1707 12,15 4,6 12,9 6,3 9,6", "1649,1345 1,9 1,4 10,53 -1,31 0,5 -1,6 -2,33 0,6 0,4 0,8 2,24 0,22 9,9 2,2 2,-1 14,-5 18,-4 40,-3 4,-1 2,0 10,-2 29,4 11,3 14,0 6,2 4,1 26,6 10,0 19,1 4,-1 4,-1 6,-1 22,0 12,1 1,0 2,3 21,32", "1928,1560 3,-1 3,-1 40,-3 2,-3 1,-1 2,-2 10,-13 14,-20 6,-5 0,0 3,-1 13,-3 7,-2 4,-1 1,-1 17,-11 5,-4 27,-9", "1143,1409 -22,12 -1,15", "983,1316 -16,8 -4,17 1,18 -3,5", "1224,1746 7,19 5,18 0,13 -3,12 -38,7 -15,3 -10,12 -10,12 -8,15"],
    Catarata: ["1951,1595 5,29 7,13 9,11 9,9 -8,31 -9,14 -2,13 -2,15", "1989,1817 9,16", "2195,1833 1,-1", "1963,1786 11,4", "1960,1730 -1,6", "1986,1808 3,9", "1974,1790 12,18", "1959,1736 2,19", "2236,1822 2,-1", "2238,1821 5,-1", "1961,1755 -3,16", "1998,1833 8,6", "1958,1771 1,11 4,4", "2196,1832 25,-9 15,-1", "2097,1890 4,-5", "2122,1846 2,0", "2119,1849 3,-3", "2185,1845 10,-12", "2101,1885 6,-14", "2031,1841 12,2", "2090,1889 7,1", "2077,1877 13,12", "2107,1871 2,-4", "2043,1843 14,22", "2109,1867 7,-14 3,-4", "2057,1865 8,8 12,4", "2161,1855 12,3 12,-13", "2006,1839 9,3 6,0 10,-1", "2124,1846 13,7 12,7 3,-1 9,-4"],
    Congos: ["1152,1991 -8,-6", "1144,1985 -17,-1 -9,4 -8,-7 -9,2 -8,0 -12,4 -26,19", "1257,2025 -17,-5", "1174,2013 -12,-7 -7,-6 -3,-9", "1240,2020 -28,-6 -11,2 -15,4 -5,-3"],
    Miradores: ["1152,1857 3,16 5,28 6,20 9,18 8,21 7,13 26,7 14,11 16,17 11,17 9,14 15,15 11,12 11,19", "1426,2143 4,2 20,17 -6,32 5,13 10,16 10,15 10,8 8,12 9,10 5,14 1,12 4,27 9,12 12,21", "1344,2127 6,-1", "1303,2085 14,12 11,13 5,10 11,7", "1350,2126 26,-6 8,-2 9,8 22,10 11,7"],
    "El Perezoso": ["1621,1658 -14,-1 -33,23 -23,15 -51,-3 -51,4", "1309,1801 -15,-12", "1449,1696 -19,19 -26,56", "1294,1789 -37,-34 -33,-9", "1404,1771 -37,33 -58,-3", "1621,1658 -2,-14 8,-16 5,-26 14,-8 23,-32 1,-1"],
    "Espadilla Sur": ["1715,1291 -35,34 -31,20 -28,29 -27,5 -34,26 -65,9 -59,8 -58,7 -42,4 -57,-1 -45,-3 -41,-12 -29,-9 -21,1 -45,-30 -22,-18 -25,-25 -18,-20 -14,-7 -14,1 -13,5 -9,1"],
    "Playa Gemelas": ["996,2033 7,8 3,5 1,9 1,8 13,-1 14,-4", "1052,2008 1,-10 0,-16 2,-18 2,-10 0,-16 4,-18 8,-18 9,-9 10,-12 14,-5 14,-4 7,-7 15,-4 14,-4", "1048,2055 8,-13", "1045,2056 3,-1", "1035,2058 10,-2", "1056,2042 -4,-34"],
    "Playa Manuel Antonio": ["1120,1436 20,14 21,24 21,44 7,27 20,41", "961,1364 14,1 16,4", "1209,1586 4,47 4,57 2,30 5,26"],
    "Puerto Escondido": ["1008,2063 -11,7 -8,5 -4,8 -1,21 7,19 -4,31 -8,34 -10,31 20,23 0,29 1,30 14,13 12,23"],
    "Punta Catedral": ["983,1316 -5,-9 2,-11 -10,-10 -8,-10 1,-15 -15,-11 -12,-1 -7,-7 -8,7 -10,-8 -8,-7 -10,-2 -12,0 -4,-17 -21,-15 -7,5 -8,1 -6,-5 -12,-5 -4,-15 -9,7 -16,3 -3,-5 -7,-2 -10,0 -1,7 -6,2 -7,0 -8,9 -9,7 -6,3 1,10 -3,10 -3,12 -2,39 -5,21 -5,20 2,15 1,14 -10,10 7,4 4,7 8,7 8,5 9,0 10,7 14,10 -1,5 9,6 1,7 6,6 3,8 5,5 5,8 9,3 7,-1 7,6 9,1 5,4 7,1 5,5 6,-8 2,-8 10,-11 7,-4 8,-1 5,4 7,-7 9,-16 -1,-20 3,-6 2,-8 -1,-9 7,-4 2,-7 25,-14 20,16"],
  }
  /** Los canales del manglar que está arriba de El Cocal, su orilla y la calle del barrio. Misma fuente y mismo formato. */
  const CANALES = [
    "6300,-580 70,-55 70,-65 80,-50 80,-50 100,0 75,22 64,-24 76,-50 113,-23 43,-12 34,-23 51,-24 52,-11 29,26 30,7 31,-20 7,-45 -21,-44 -34,-35 -42,-22 -16,-15 -5,-24 12,-20 20,-23 38,-13 23,-15 16,-28 21,-13 19,4 29,0 16,-13 33,-28 34,-9 39,-12 29,-10 23,-20 32,-22 27,-34",
    "7598,-1373 27,-37 13,-51 0,-37 -17,-56 -11,-49 26,-30 14,-45 32,-52 44,-7 53,-54",
    "7280,-1188 50,42 44,41 25,31 23,32 22,11 22,-2 27,-8 19,4 9,15 -2,24 6,22 17,9 14,-6 24,-15 14,-2 23,8 54,28 28,8 30,0 19,15 5,12 -5,16 -14,2 -18,-6 -17,-2 -19,7 -47,17 -32,17 -6,10 1,11 14,8 11,0 11,-5 18,-7 18,5 9,23 15,18 15,4 13,-4 10,-14 4,-28 16,-20 14,2 13,19 15,34 17,66 -1,20",
  ]
  const ORILLA_MANGLAR = "6766,-394 26,10 -1,38 145,-25 10,35 -64,30 -37,45 39,65 37,7 48,-40 207,-88 64,-73 124,-82 28,-49 -49,-125 134,-54 57,10 15,37 40,-4 -6,-46 109,-16 21,95 193,-37 -29,-82 197,-78 128,72 35,51 80,-18 -6,63 77,127 -17,72 -71,75 164,-62 119,47 137,-60 0,-72 -207,29 -70,-41 41,-162 -107,-19 41,-78 -4,-47 -56,-42 -88,3 1,-31 83,8 -12,-72 -48,-8 -134,47 -122,13 -44,33 -37,-207 66,-37 50,-170 -42,0 -37,-36 -17,-93 -44,-26 18,-43 56,3 13,-24 -56,-39 -16,-34 16,-33 89,-43 -76,-60 -13,-71 -79,34 -15,-56 -29,-19 0,-52 -44,-17 22,-39 199,-94 108,-203 -64,-85 -72,10 -83,73 -109,56 4,114 -39,41 -167,45 -321,285 -24,94 54,82 -4,60 -59,108 -77,49 -148,-75 -88,82 -32,62 32,48 -275,254 -6,56 101,11 23,21 -3,38 53,7 35,44 82,-20 14,22 -34,39 28,61 -125,76 59,150 -160,32 45,18"
  const CALLE_COCAL = "6580,-862 31,-93 12,-35 156,-174 60,-73 36,-51 28,-38 22,-31 81,-114 43,-61 28,-45 65,-106 40,-53"
  const trazar = (tramo) => {
    let [y, x] = [0, 0]
    return tramo.split(" ").map((paso) => { const [dy, dx] = paso.split(",").map(Number); y += dy; x += dx; return [9.37 + y / 1e5, -84.16 + x / 1e5] })
  }
  const senderos = Object.entries(SENDEROS).map(([nombre, tramos]) => ({ nombre, tramos: tramos.map(trazar) }))
  const canales = CANALES.map(trazar)
  const orillaManglar = trazar(ORILLA_MANGLAR)
  const calleCocal = trazar(CALLE_COCAL)
  const PARQUE = [[9.3764, -84.1502], [9.3917, -84.1366]]
  /** Metros de un punto al tramo más cercano. A esta escala el terreno se trata como plano. */
  const lejosDe = ({ lat, lng }, tramo) => Math.min(...tramo.slice(1).map((hasta, i) => {
    const [ay, ax, by, bx] = [tramo[i][0] - lat, tramo[i][1] - lng, hasta[0] - lat, hasta[1] - lng].map((grados, n) => grados * (n % 2 ? 109800 : 110600))
    const largo = (bx - ax) ** 2 + (by - ay) ** 2
    const t = largo ? Math.max(0, Math.min(1, -(ax * (bx - ax) + ay * (by - ay)) / largo)) : 0
    return Math.hypot(ax + t * (bx - ax), ay + t * (by - ay))
  }))
  const dentroDe = ({ lat, lng }, [[sur, oeste], [norte, este]]) => lat >= sur && lat <= norte && lng >= oeste && lng <= este
  /** Un punto está dentro si una línea hacia el este cruza la orilla un número impar de veces. */
  const enElManglar = ({ lat, lng }) => orillaManglar.reduce((dentro, [ay, ax], i) => {
    const [by, bx] = orillaManglar.at(i - 1)
    return (ay > lat) !== (by > lat) && lng < ax + ((lat - ay) * (bx - ax)) / (by - ay) ? !dentro : dentro
  }, false)
  const lugarEnCocal = (lugar) => {
    if (Math.min(...canales.map((canal) => lejosDe(lugar, canal))) < 45) return "En el agua, manglar de El Cocal"
    if (enElManglar(lugar)) return "En el manglar de El Cocal"
    return lejosDe(lugar, calleCocal) < 120 ? "En El Cocal" : ""
  }
  const nombreDelLugar = (lugar) => {
    if (!dentroDe(lugar, PARQUE)) return lugarEnCocal(lugar)
    const [cerca] = senderos.map(({ nombre, tramos }) => ({ nombre, metros: Math.min(...tramos.map((tramo) => lejosDe(lugar, tramo))) })).sort((a, b) => a.metros - b.metros)
    return cerca.nombre && cerca.metros < 40 ? `En el parque, sendero ${cerca.nombre}` : "En el parque"
  }

  /** La librería del mapa se descarga la primera vez que se abre la pestaña, y solo si es exactamente la esperada. */
  const cargarLeaflet = () => window.L ? Promise.resolve() : new Promise((listo, falla) => {
    document.head.append(
      h("link", { rel: "stylesheet", href: `${LEAFLET}.css`, integrity: "sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H", crossOrigin: "anonymous" }),
      h("script", { src: `${LEAFLET}.js`, integrity: "sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH", crossOrigin: "anonymous", onload: listo, onerror: falla }))
  })
  async function prepararMapa() {
    if (mapa) return
    await cargarLeaflet()
    const L = window.L
    mapa = L.map(lienzo, { zoomControl: false }).fitBounds(PARQUE)
    mapa.attributionControl.setPrefix(false)
    L.control.zoom({ position: "topright", zoomInTitle: "Acercar", zoomOutTitle: "Alejar" }).addTo(mapa)
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, detectRetina: true, referrerPolicy: "strict-origin-when-cross-origin", attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(mapa)
    for (const { nombre, tramos } of senderos) {
      L.polyline(tramos, { color: "#fff", weight: 8, interactive: false }).addTo(mapa)
      L.polyline(tramos, { color: "#a83a0b", weight: 4, interactive: false }).addTo(mapa)
      const largo = [...tramos].sort((a, b) => b.length - a.length)[0]
      if (nombre) L.tooltip({ permanent: true, direction: "center", className: "ea-sendero" }).setLatLng(largo[largo.length >> 1]).setContent(nombre).addTo(mapa)
    }
    L.polygon(orillaManglar, { stroke: false, fillColor: "#0f766e", fillOpacity: .16, interactive: false }).addTo(mapa)
    for (const canal of canales) {
      L.polyline(canal, { color: "#fff", weight: 8, interactive: false }).addTo(mapa)
      L.polyline(canal, { color: "#0369a1", weight: 4, interactive: false }).addTo(mapa)
    }
    L.tooltip({ permanent: true, direction: "center", className: "ea-sendero ea-canal" }).setLatLng([9.4435, -84.1748]).setContent("Manglar de El Cocal").addTo(mapa)
    const acercado = () => { lienzo.dataset.lejos = mapa.getZoom() < 15 ? "si" : "" }
    mapa.on("zoomend", acercado)
    acercado()
    new ResizeObserver(() => mapa.invalidateSize()).observe(lienzo)
  }

  const haceCuanto = (en, ahora) => { const minutos = Math.floor((ahora - en) / 60000); return minutos < 2 ? "ahora mismo" : minutos < 60 ? `hace ${minutos} min` : `a las ${horaDe(en)}` }
  const iniciales = (nombre) => nombre.trim().split(/\s+/).slice(0, 2).map(([letra]) => letra.toUpperCase()).join("")
  const urlGuia = (codigo) => `${location.origin}/guia/${codigo}`
  const porWhatsApp = (telefono, texto) => `https://wa.me/${telefono ?? ""}?text=${encodeURIComponent(texto)}`
  const paraGuia = ({ nombre, codigo }) => `Hola ${nombre.trim().split(/\s+/)[0]}. Este es tu enlace de Epic, ábrelo y sigue los 3 pasos para que la oficina vea dónde vas. Es una sola vez y toma unos 2 minutos. Se ve siempre, también cuando no tienes tour, y la apagas cuando quieras en la app: ${urlGuia(codigo)}`

  /** Arriba se elige el recorrido: el kayak es la misma página que abre el enlace directo; el parque sigue en su mapa. */
  const marcoKayak = h("iframe", { title: "Mapa del kayak en vivo", allow: "geolocation" })
  const zonas = { kayak: h("button", { type: "button", onclick: () => verZona("kayak") }, "Kayak"), parque: h("button", { type: "button", onclick: () => { verZona("parque"); mapa?.fitBounds(PARQUE) } }, "Parque") }
  const cuadro = h("div", { className: "ea-cuadro" }, h("div", { className: "ea-zonas", role: "group", "aria-label": "Recorrido" }, zonas.kayak, zonas.parque), marcoKayak, lienzo)
  function verZona(zona) {
    cuadro.dataset.zona = zona
    for (const [cual, control] of Object.entries(zonas)) control.ariaPressed = String(cual === zona)
    if (zona === "kayak" && !marcoKayak.src) marcoKayak.src = "/mapa/epic"
    if (zona === "parque") mapa?.invalidateSize()
  }
  /** El kayak de mar y el alquiler no pasan por el manglar. */
  const esKayak = ({ tour }) => /kayak|cocal/.test(plano(tour)) && !/\bsea\b|\bmar\b|alquiler/.test(plano(tour))
  const EN_MARCHA = ["en_camino", "tarde", "sin_noticias", "en_tour"]
  /** Abre en el kayak. Solo abre en el parque si allá hay movimiento y en el manglar no. */
  function zonaDeAhora({ grupos, equipo }) {
    const enMarcha = grupos.filter(({ estado }) => EN_MARCHA.includes(estado))
    const lugares = equipo.map(({ lugar }) => lugar).filter((lugar) => lugar?.fresca)
    const parque = enMarcha.some(({ tour }) => /manuel antonio/.test(plano(tour))) || lugares.some((lugar) => dentroDe(lugar, PARQUE))
    const manglar = enMarcha.some(esKayak) || lugares.some((lugar) => lugarEnCocal(lugar))
    return parque && !manglar ? "parque" : "kayak"
  }

  const verEnMapa = (lugar, nombre) => {
    const zona = dentroDe(lugar, PARQUE) ? "parque" : "kayak"
    verZona(zona)
    if (zona === "kayak") marcoKayak.contentWindow.postMessage({ ver: nombre }, location.origin)
    else mapa?.setView([lugar.lat, lugar.lng], 17)
    cuadro.scrollIntoView({ block: "nearest", behavior: "smooth" })
  }
  function ponerAlfileres(grupos, equipo, ahora) {
    if (!mapa) return
    const L = window.L
    const vivos = new Map(equipo.filter(({ lugar }) => lugar).map((uno) => [uno.codigo, uno]))
    for (const [codigo, alfiler] of alfileres) if (!vivos.has(codigo)) { alfiler.remove(); alfileres.delete(codigo) }
    for (const [codigo, { nombre, lugar }] of vivos) {
      const grupo = grupos.find(({ personas }) => personas.some((una) => una.enlace === codigo && una.lugar))
      const alfiler = alfileres.get(codigo) ?? L.marker([lugar.lat, lugar.lng], { icon: L.divIcon({ className: "ea-alfiler", html: "" }), title: nombre, alt: nombre })
        .bindPopup("").bindTooltip(nombre.trim(), { permanent: true, direction: "bottom", offset: [0, 20], className: "ea-nombre" }).addTo(mapa)
      alfileres.set(codigo, alfiler)
      const caja = alfiler.getElement()
      caja.textContent = iniciales(nombre)
      caja.dataset.estado = lugar.fresca ? grupo?.estado ?? "" : "vieja"
      caja.classList.add("ea-anda")
      alfiler.setLatLng([lugar.lat, lugar.lng])
      const detalles = [grupo ? `${grupo.tour}, ${grupo.hora}` : "Sin tour ahora", nombreDelLugar(lugar), haceCuanto(lugar.en, ahora)].filter(Boolean)
      alfiler.setPopupContent(h("div", {}, h("strong", {}, nombre), detalles.map((detalle) => h("div", {}, detalle))))
      setTimeout(() => caja.classList.remove("ea-anda"), 1300)
    }
  }

  function filaGrupo(grupo, ahora) {
    const { tour, hora, estado, reservas, personas } = grupo
    const clave = reservas[0].id
    const listas = reservas.filter(({ estado: marca }) => marca).length
    const lugar = personas.map((persona) => persona.lugar).filter(Boolean).sort((a, b) => b.en - a.en)[0]
    return h("details", { className: "ea-grupo", open: abiertosMapa.has(clave), ontoggle: ({ currentTarget }) => (currentTarget.open ? abiertosMapa.add(clave) : abiertosMapa.delete(clave)) },
      h("summary", {},
        h("span", { className: "ea-hora" }, hora ?? "—"),
        h("span", {}, h("strong", {}, tour), h("span", { className: "ea-tenue" }, `${personas.map(({ nombre }) => nombre).join(" y ") || "Sin guía"}. ${listas} de ${cuenta(reservas.length, "recogida", "recogidas")}`),
          h("span", { className: "ea-tenue" }, lugar ? `Ubicación de ${haceCuanto(lugar.en, ahora)}` : "Nadie comparte su ubicación")),
        h("span", { className: "ea-marcha", "data-estado": estado }, MARCHA[estado])),
      reservas.map((una) => h("div", { className: "ea-parada", "data-estado": una.estado ?? "" },
        h("span", {}, h("strong", {}, `${una.cliente}, ${una.personas} pax`), h("span", { className: "ea-tenue" }, [una.hora, una.hotel ?? una.recogida, una.habitacion && `habitación ${una.habitacion}`].filter(Boolean).join(", "))),
        h("span", { className: una.estado === "no_llego" ? "ea-falla" : una.estado ? "ea-si" : "ea-tenue" }, una.estado ? `${una.estado === "subio" ? "Subió" : "No llegó"}, ${horaDe(una.marcada)}` : "Falta"))),
      h("div", { className: "ea-pie" },
        lugar && boton("Ver en el mapa", () => verEnMapa(lugar, personas.find((una) => una.lugar === lugar).nombre), "ea-chico"),
        !lugar && personas.filter(({ enlace }) => enlace).map((persona) => h("a", { className: "ea-boton ea-chico", target: "_blank", rel: "noreferrer", href: porWhatsApp(persona.telefono, paraGuia({ ...persona, codigo: persona.enlace })) }, `Pedirle a ${persona.nombre.trim().split(/\s+/)[0]}`))))
  }

  const buscarPersona = h("input", { type: "search", placeholder: "Buscar guía o chofer", "aria-label": "Buscar guía o chofer", oninput: () => filtrarEquipo() })
  const filasEquipo = h("div", {})
  const filtrarEquipo = () => { for (const fila of filasEquipo.children) fila.hidden = !plano(fila.dataset.nombre).includes(plano(buscarPersona.value.trim())) }
  const cajaEquipo = h("details", { className: "ea-tarjeta ea-equipo" }, h("summary", {}, "Enlaces de guías y choferes"),
    h("p", { className: "ea-tenue" }, "Envíaselo una vez. Su página la lleva por 3 pasos: instalar la app gratis Traccar Client, conectarla y encenderla. Desde ese día la ves sola, también sin tour y con el teléfono bloqueado. El mapa lo ven solo quienes entran a Epic con su usuario."),
    h("div", { className: "ea-pie" }, buscarPersona), filasEquipo)

  /** Quién ya dio el permiso, dónde está y cuándo dio señal. */
  const conectados = h("section", { className: "ea-tarjeta ea-conectados" })
  function filaConectado(uno, ahora) {
    const { nombre, tipo, lugar, siempre, auto } = uno
    const donde = lugar && nombreDelLugar(lugar)
    return h("div", { className: "ea-linea" },
      h("div", {}, h("strong", {}, nombre), h("p", { className: "ea-tenue" }, `${tipo === "guia" ? "Guía" : "Chofer"}. ${lugar ? `${donde ? `${donde}. ` : ""}Ubicación de ${haceCuanto(lugar.en, ahora)}` : `Última señal ${momento(auto)}`}`),
        auto && !siempre && h("p", { className: "ea-aviso-fila" }, "Se conectó cuando la ubicación se veía solo en horas de tour. Falta que abra su enlace y toque Conectar para verla siempre.")),
      h("span", { className: "ea-opciones" },
        lugar && boton("Ver en el mapa", () => verEnMapa(lugar, nombre), "ea-chico"),
        auto && !siempre && h("a", { className: "ea-boton ea-chico", target: "_blank", rel: "noreferrer", href: porWhatsApp(uno.telefono, `Hola ${nombre.trim().split(/\s+/)[0]}. Ahora la oficina de Epic quiere ver tu ubicación siempre, también cuando no tienes tour. Si estás de acuerdo, abre tu enlace, toca Conectar y acepta: ${urlGuia(uno.codigo)}`) }, "Pedírselo")))
  }

  /** Solo para el dueño: el mapa en una página propia, que abre sin iniciar sesión. */
  const directo = h("section", { className: "ea-tarjeta ea-conectados" })
  function pintarDirecto({ enlace }) {
    directo.hidden = !enlace
    if (!enlace || directo.dataset.enlace === enlace) return
    directo.dataset.enlace = enlace
    const url = `${location.origin}/mapa/${enlace}`
    directo.replaceChildren(h("h3", {}, "Mapa del kayak por enlace"),
      h("p", { className: "ea-tenue ea-nadie" }, "Es el mismo mapa y abre sin iniciar sesión. Quien tenga este enlace ve dónde van los guías. Si llega a otra persona, cámbialo y el anterior deja de abrir."),
      h("div", { className: "ea-pie" },
        h("a", { className: "ea-boton ea-chico", target: "_blank", rel: "noreferrer", href: url }, "Abrir"),
        boton("Copiar enlace", (evento) => copiar(url, evento.currentTarget), "ea-chico"),
        accion("Cambiar enlace", "enlace_mapa", () => (confirm("El enlace actual dejará de abrir. ¿Lo cambio?") ? {} : null), pintarDirecto, "ea-chico")))
  }

  function pintarMapa({ grupos, equipo, ahora, dueno, enlace }) {
    pintarDirecto({ enlace })
    const orden = ["tarde", "sin_noticias", "en_camino", "por_salir", "sin_hora", "en_tour", "nadie", "terminado"]
    listaGrupos.replaceChildren(...(grupos.length
      ? [...grupos].sort((a, b) => orden.indexOf(a.estado) - orden.indexOf(b.estado)).map((grupo) => filaGrupo(grupo, ahora))
      : [h("p", { className: "ea-vacio" }, "Hoy no hay salidas confirmadas.")]))
    filasEquipo.replaceChildren(...equipo.map((uno) => h("div", { className: "ea-linea", "data-nombre": uno.nombre },
      h("div", {}, h("strong", {}, uno.nombre), h("p", { className: "ea-tenue" }, `${uno.tipo === "guia" ? "Guía" : "Chofer"}. ${uno.lugar ? "Comparte su ubicación" : uno.auto ? `Última señal ${momento(uno.auto)}` : "Sin ubicación por ahora"}`)),
      h("span", { className: "ea-opciones" },
        h("a", { className: "ea-boton ea-chico", target: "_blank", rel: "noreferrer", href: porWhatsApp(uno.telefono, paraGuia(uno)) }, "WhatsApp"),
        boton("Copiar", (evento) => copiar(urlGuia(uno.codigo), evento.currentTarget), "ea-chico"),
        dueno && accion("Cambiar enlace", "equipo", () => (confirm(`El enlace actual de ${uno.nombre} dejará de funcionar. ¿Lo cambio?`) ? { codigo: uno.codigo } : null), pintarMapa, "ea-chico")))))
    filtrarEquipo()
    const activos = equipo.filter(({ auto, lugar }) => auto || lugar).sort((a, b) => (b.lugar?.en ?? b.auto) - (a.lugar?.en ?? a.auto))
    const visibles = equipo.filter(({ lugar }) => lugar)
    conectados.replaceChildren(
      h("h3", {}, `Conectados: ${activos.length} de ${equipo.length}`),
      h("div", { className: "ea-pie" },
        visibles.length > 0 && boton("Ver a todos", () => { verZona("parque"); mapa?.fitBounds(visibles.map(({ lugar }) => [lugar.lat, lugar.lng]), { padding: [60, 60], maxZoom: 17 }); lienzo.scrollIntoView({ block: "nearest", behavior: "smooth" }) }, "ea-chico")),
      ...(activos.length ? activos.map((uno) => filaConectado(uno, ahora)) : [h("p", { className: "ea-tenue ea-nadie" }, "Ahora nadie comparte su ubicación. Envía el enlace desde la lista de abajo.")]))
    ponerAlfileres(grupos, equipo, ahora)
  }

  async function abrirMapa() {
    const primera = !cuadro.dataset.zona
    if (primera) verZona("kayak")
    if (!vistaMapa.children.length) vistaMapa.append(cuadro, h("div", { className: "ea-hoja" }, directo, conectados, listaGrupos, cajaEquipo))
    clearInterval(relojMapa)
    const refrescarMapa = async () => {
      if (!vistaMapa.isConnected) return clearInterval(relojMapa)
      // Con un menú abierto o escribiendo, la lista espera para no moverse bajo el dedo.
      if (document.hidden || filasEquipo.contains(document.activeElement)) return
      try {
        ultimoMapa = await pedir("mapa")
        pintarMapa(ultimoMapa)
      } catch (error) {
        if (!listaGrupos.children.length) listaGrupos.replaceChildren(h("p", { className: "ea-vacio ea-falla" }, error.message))
      }
    }
    relojMapa = setInterval(refrescarMapa, 15000)
    await Promise.all([refrescarMapa(), prepararMapa().catch(() => lienzo.replaceChildren(h("p", { className: "ea-vacio" }, "No se pudo cargar el mapa. La lista de grupos sí está al día.")))])
    if (!mapa || !ultimoMapa) return
    if (primera && zonaDeAhora(ultimoMapa) === "parque") verZona("parque")
    if (primera) mapa.fitBounds(PARQUE)
    pintarMapa(ultimoMapa)
  }

  // ------------------------------------------------------------- Cambios

  const historia = h("div", { className: "ea-hoja" })
  async function cargarHistoria() {
    historia.replaceChildren(h("p", { className: "ea-vacio ea-pensando" }, "Cargando…"))
    try {
      const { cambios } = await pedir("historial")
      historia.replaceChildren(cambios.length ? h("div", { className: "ea-tarjeta ea-historia" }, cambios.map((cambio) => {
        const estado = h("span", { role: "status", className: "ea-tenue" }, cambio.estado === "deshecho" ? "Deshecho" : "")
        return h("div", {}, h("details", {},
          h("summary", {}, h("strong", {}, cambio.resumen), h("span", { className: "ea-tenue" }, `${momento(cambio.guardado_en)}, ${cambio.usuario}`)),
          h("div", { className: "ea-cambios" }, cambio.operaciones.map(({ titulo, lineas }) => h("div", { className: "ea-cambio" }, h("span", {}), h("div", {}, h("h4", {}, titulo), detalle(lineas))))),
          h("div", { className: "ea-pie" }, cambio.estado === "guardado" && deshacerBoton(cambio.id, estado), estado)))
      })) : h("p", { className: "ea-tarjeta ea-vacio" }, "Aquí verás cada cambio que guardes con el agente, y podrás deshacerlo."))
    } catch (error) {
      historia.replaceChildren(h("p", { className: "ea-vacio ea-falla" }, error.message))
    }
  }

  // -------------------------------------------------------------- Avisos

  const enIphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  const instalada = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true
  const puedeSonar = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
  const avisosBoton = boton("Activar avisos", () => abrirAvisos())
  const ventana = h("dialog", { className: "ea ea-ventana", "aria-label": "Avisos en este aparato" })
  const suscripcion = async () => (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription()
  const CALLADO = "ea-avisos-luego"
  const llamado = h("div", { className: "ea-llamado", hidden: true },
    h("p", {}, h("strong", {}, "Este aparato no te avisa todavía."), h("span", {}, " Actívalo y suena cada vez que un hotel mande algo.")),
    h("span", { className: "ea-opciones" }, boton("Activar avisos", () => abrirAvisos(), "ea-fuerte"), boton("Ahora no", () => { avisosBoton.hidden = !(llamado.hidden = true); try { localStorage.setItem(CALLADO, Date.now()) } catch {} })))
  const marcarAvisos = (activos) => {
    avisosBoton.textContent = activos ? "Avisos activos" : "Activar avisos"
    avisosBoton.dataset.activos = activos ? "si" : ""
    let luego = 0
    try { luego = Number(localStorage.getItem(CALLADO)) } catch {}
    // En una computadora que no puede sonar no se insiste. "Ahora no" lo calla una semana.
    llamado.hidden = activos || !(puedeSonar || enIphone) || Date.now() - luego < 7 * 86400000
    avisosBoton.hidden = !llamado.hidden
  }

  /** Al abrir Epic, este aparato se vuelve a anotar por si el teléfono cambió su dirección de avisos. */
  async function revisarAvisos() {
    const actual = puedeSonar && Notification.permission === "granted" ? await suscripcion().catch(() => null) : null
    if (!actual) return marcarAvisos(false)
    marcarAvisos(true)
    navigator.serviceWorker.getRegistration("/").then((registro) => registro.update()).catch(() => {})
    pedir("avisos", { suscripcion: actual }).catch(() => {})
  }

  async function activarAvisos() {
    if ((await Notification.requestPermission()) !== "granted")
      throw new Error("El teléfono no dio permiso. Actívalo en los ajustes del aparato, en las notificaciones de Epic, y vuelve a intentarlo.")
    await navigator.serviceWorker.register("/api/agente/avisos.js", { scope: "/" })
    const registro = await navigator.serviceWorker.ready
    const { llave } = await pedir("avisos")
    const bytes = Uint8Array.from(atob(llave.replace(/-/g, "+").replace(/_/g, "/")), (letra) => letra.charCodeAt(0))
    const nueva = await registro.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes })
    const respuesta = await pedir("avisos", { suscripcion: nueva })
    if (respuesta.aviso) throw new Error(respuesta.aviso)
    marcarAvisos(true)
  }

  function abrirAvisos() {
    const estado = h("p", { role: "status", className: "ea-tenue" })
    const cerrar = boton("Cerrar", () => ventana.close())
    const activos = Boolean(avisosBoton.dataset.activos)
    const paso = (texto) => h("li", {}, texto)
    const con = (texto, hacer, clase) => {
      const control = boton(texto, async () => {
        control.disabled = true
        estado.className = "ea-tenue"
        estado.textContent = "Un momento…"
        try {
          estado.textContent = await hacer()
          control.remove()
        } catch (error) {
          estado.className = "ea-falla"
          estado.textContent = error.message
          control.disabled = false
        }
      }, clase)
      return control
    }
    ventana.replaceChildren(h("h2", {}, activos ? "Avisos activos en este aparato" : "Avisos en este aparato"),
      ...(activos ? [
        h("p", {}, "Te avisamos de cada reserva nueva y de cada cambio que pida un hotel."), estado,
        h("div", { className: "ea-opciones" }, cerrar, con("Dejar de avisar aquí", async () => {
          const actual = await suscripcion()
          if (actual) {
            await pedir("avisos", { quitar: actual.endpoint })
            await actual.unsubscribe()
          }
          marcarAvisos(false)
          return "Listo. Este aparato ya no recibe avisos."
        })),
      ] : enIphone && !instalada ? [
        h("p", {}, "En el iPhone, Epic tiene que estar en tu pantalla de inicio. Se hace una sola vez:"),
        h("ol", {}, paso("Abre esta página en Safari y toca Compartir, el cuadro con la flecha hacia arriba."), paso("Toca Agregar a inicio y luego Agregar."), paso("Abre Epic desde el ícono nuevo, inicia sesión y toca Activar avisos.")),
        h("div", { className: "ea-opciones" }, cerrar),
      ] : !puedeSonar ? [h("p", {}, "Este navegador no puede recibir avisos. Prueba con Safari en el iPhone o con Chrome."), h("div", { className: "ea-opciones" }, cerrar)] : [
        h("p", {}, "Suena en este aparato cuando entra una reserva nueva o un hotel pide un cambio, aunque Epic esté cerrado."), estado,
        h("div", { className: "ea-opciones" }, con("Activar", async () => { await activarAvisos(); return "Listo. Te acabo de mandar un aviso de prueba." }, "ea-fuerte"), cerrar),
      ]))
    ventana.showModal()
  }

  // --------------------------------------------------------------- Marco

  const vistas = { chat: ["Chat", vistaChat], auditoria: ["Auditoría", vistaAuditoria], operacion: ["Operación", hoja], mapa: ["Mapa", vistaMapa], ingresadas: ["Ingresadas", vistaIngresadas], hoteles: ["Hoteles", vistaHoteles], precios: ["Precios", vistaPrecios], entradas: ["Entradas", vistaEntradas], control: ["Control", vistaControl], eliminar: ["Eliminar", vistaEliminar], cambios: ["Cambios guardados", historia] }
  const cuerpo = h("div", { className: "ea-cuerpo" }, vistaChat)
  const pestanas = Object.fromEntries(Object.entries(vistas).map(([clave, [nombre]]) => [clave,
    h("button", { type: "button", role: "tab", "aria-selected": String(clave === "chat"), onclick: () => (clave === "operacion" ? abrirOperacion() : mostrar(clave)) }, nombre)]))
  function mostrar(clave) {
    for (const [otra, pestana] of Object.entries(pestanas)) pestana.setAttribute("aria-selected", String(otra === clave))
    pestanas[clave].scrollIntoView({ block: "nearest", inline: "nearest" })
    cuerpo.replaceChildren(vistas[clave][1])
    if (clave === "cambios") cargarHistoria()
    if (clave === "entradas") cargarEntradas()
    if (clave === "control") abrirVista(vistaControl, "control", pintarControl)
    if (clave === "precios") abrirVista(vistaPrecios, "precios", pintarPrecios)
    if (clave === "auditoria") abrirVista(vistaAuditoria, "auditoria", pintarAuditoria)
    if (clave === "ingresadas") abrirVista(vistaIngresadas, "ingresadas", pintarIngresadas)
    if (clave === "eliminar") abrirVista(vistaEliminar, "eliminar", pintarEliminar)
    if (clave === "mapa") abrirMapa()
    if (clave === "hoteles") abrirVista(vistaHoteles, "hoteles", pintarHoteles)
  }

  const enlaces = h("nav", { className: "ea-enlaces", "aria-label": "Secciones del agente" })
  const raiz = h("div", { className: "ea" },
    h("header", { className: "ea-cabeza" },
      h("div", {}, h("h1", {}, "Agente Epic"), h("p", {}, "Consulta y cambia los datos de Epic, y prepara la operación.")), enlaces),
    llamado,
    h("div", { className: "ea-pestanas", role: "tablist" }, Object.values(pestanas)),
    cuerpo,
  )

  /** Los accesos y el total por revisar salen de la vista original, que decide quién los ve. */
  function pintarEnlaces(seccion) {
    const pendientes = seccion.querySelector('a[href="/reservas/recepcionista"] strong')?.textContent
    const permitido = seccion.querySelector('a[href="/asistente/actividad"]')
    enlaces.replaceChildren(
      h("a", { className: "ea-boton", href: "/reservas/recepcionista" }, "Solicitudes", pendientes && h("b", {}, pendientes)),
      ...(permitido ? [h("a", { className: "ea-boton", href: "/asistente/actividad" }, "Actividad"), h("a", { className: "ea-boton", href: "/asistente/whatsapp" }, "WhatsApp")] : []),
      avisosBoton,
      boton("Preparar operación", () => abrirOperacion(), "ea-fuerte"),
    )
  }

  function montar() {
    revisarReservas()
    const seccion = document.querySelector("#epic-message")?.closest("section")
    if (!seccion) return raiz.remove()
    // Antes de que React termine de montar la página, un nodo ajeno la haría empezar de nuevo.
    if (raiz.isConnected || !Object.keys(seccion).some((clave) => clave.startsWith("__react"))) return
    pintarEnlaces(seccion)
    seccion.parentElement.append(raiz)
    document.body.append(ventana)
    revisarAvisos()
    cargarHoy()
    cargarCorreos()
    // Los correos del agente traen aquí directo.
    const enlace = new URLSearchParams(location.search)
    const vista = ["auditoria", "mapa", "ingresadas", "hoteles", "precios", "entradas", "control", "eliminar"].find((clave) => enlace.has(clave))
    if (enlace.get("operacion")) abrirOperacion(enlace.get("operacion"))
    else if (enlace.has("reparto")) abrirReparto()
    else if (vista) mostrar(vista)
  }
  new MutationObserver(montar).observe(document.body, { childList: true, subtree: true })
  const intento = setInterval(() => (montar(), raiz.isConnected && clearInterval(intento)), 150)
  setTimeout(() => clearInterval(intento), 20000)
})()
