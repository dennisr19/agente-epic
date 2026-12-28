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
    ["Consultar", ["¿Qué reservas hay para mañana?", "¿Qué salidas no tienen guía esta semana?"]],
    ["Cambiar datos", ["Pasa la reserva T… para el viernes a las 7:30", "Agrega un guía nuevo: "]],
    ["Cuentas en dólares", ["¿Cuánto se le debe a cada guía?", "¿Cuánta comisión se debe este mes?"]],
    ["Reservas nuevas", ["Crea una reserva: ", "Pega aquí el mensaje de un hotel o cliente: "]],
  ]
  const conversacion = []
  let ocupado = false
  const mensajes = h("div", { className: "ea-mensajes", role: "log", "aria-live": "polite" })
  const escribir = h("textarea", {
    rows: 1, maxLength: 6000, "aria-label": "Mensaje para el agente", placeholder: "Escribe lo que necesitas",
    oninput: () => ajustar(),
    onkeydown: (evento) => {
      if (evento.key !== "Enter" || evento.shiftKey || evento.isComposing) return
      evento.preventDefault()
      enviar(escribir.value)
    },
  })
  const enviarBoton = h("button", { type: "submit", className: "ea-boton ea-fuerte" }, "Enviar")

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
            frases.map((frase) => h("button", { type: "button", onclick: () => (frase.startsWith("¿") ? enviar(frase) : preparar(frase)) }, frase.trim()))),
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
      respuesta.aviso && h("p", {}, respuesta.aviso),
      respuesta.opciones?.length > 0 && h("div", { className: "ea-opciones" }, respuesta.opciones.map((opcion) => boton(opcion, () => enviar(opcion), "ea-chico"))),
      respuesta.copiar && h("div", { className: "ea-propuesta" },
        h("header", {}, "Respuesta para el cliente"),
        h("div", { className: "ea-cambio" }, h("span", {}), h("p", {}, respuesta.copiar)),
        h("div", { className: "ea-pie" }, boton("Copiar respuesta", (evento) => copiar(respuesta.copiar, evento.currentTarget), "ea-chico"))),
      respuesta.operacion && h("div", {}, boton("Abrir la operación", () => abrirOperacion(respuesta.operacion), "ea-fuerte")),
    )
  }

  /** Lo que el modelo necesita recordar de cada respuesta, sin mandarle las tablas. */
  const recordar = ({ texto, aviso, opciones, bloques, propuesta: cambio, operacion }) =>
    [texto, aviso, opciones?.join(", "), bloques?.map((uno) => uno.texto).join(" "), cambio && `Propuse: ${cambio.operaciones.slice(0, 5).map(({ titulo }) => titulo).join("; ")}`, operacion]
      .filter(Boolean).join(" ").slice(0, 1200)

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
      const { datos, porAutorizar } = await pedir("hoy")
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
    h("div", { className: "ea-tarjeta ea-conversacion" }, mensajes,
      h("form", { className: "ea-redactar", onsubmit: (evento) => { evento.preventDefault(); enviar(escribir.value) } }, escribir, enviarBoton)),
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
      encabezado(reservas.length > 0 && h("div", { className: "ea-fecha ea-acciones" }, estado, guardar, autorizar)),
      h("div", { className: "ea-barra" }, h("h2", { style: "font-size:18px;font-weight:700" }, `Operación del ${fechaLarga(fecha)}`), faltan),
      ...(reservas.length ? [autorizacion] : []),
      reservas.length ? h("div", { className: "ea-tarjeta" }, salidas) : h("p", { className: "ea-tarjeta ea-vacio" }, "No hay salidas ese día."),
      mensajesGuias,
    )
    if (reservas.length) cargarEnvios()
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

  // --------------------------------------------------------------- Marco

  const vistas = { chat: ["Chat", vistaChat], operacion: ["Operación", hoja], cambios: ["Cambios guardados", historia] }
  const cuerpo = h("div", { className: "ea-cuerpo" }, vistaChat)
  const pestanas = Object.fromEntries(Object.entries(vistas).map(([clave, [nombre]]) => [clave,
    h("button", { type: "button", role: "tab", "aria-selected": String(clave === "chat"), onclick: () => (clave === "operacion" ? abrirOperacion() : mostrar(clave)) }, nombre)]))
  function mostrar(clave) {
    for (const [otra, pestana] of Object.entries(pestanas)) pestana.setAttribute("aria-selected", String(otra === clave))
    cuerpo.replaceChildren(vistas[clave][1])
    if (clave === "cambios") cargarHistoria()
  }

  const enlaces = h("nav", { className: "ea-enlaces", "aria-label": "Secciones del agente" })
  const raiz = h("div", { className: "ea" },
    h("header", { className: "ea-cabeza" },
      h("div", {}, h("h1", {}, "Agente Epic"), h("p", {}, "Consulta y cambia los datos de Epic, y prepara la operación.")), enlaces),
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
      boton("Preparar operación", () => abrirOperacion(), "ea-fuerte"),
    )
  }

  function montar() {
    const seccion = document.querySelector("#epic-message")?.closest("section")
    if (!seccion) return raiz.remove()
    // Antes de que React termine de montar la página, un nodo ajeno la haría empezar de nuevo.
    if (raiz.isConnected || !Object.keys(seccion).some((clave) => clave.startsWith("__react"))) return
    pintarEnlaces(seccion)
    seccion.parentElement.append(raiz)
    cargarHoy()
    cargarCorreos()
    // El correo de la noche trae aquí directo.
    const dia = new URLSearchParams(location.search).get("operacion")
    if (dia) abrirOperacion(dia)
  }
  new MutationObserver(montar).observe(document.body, { childList: true, subtree: true })
  const intento = setInterval(() => (montar(), raiz.isConnected && clearInterval(intento)), 150)
  setTimeout(() => clearInterval(intento), 20000)
})()
