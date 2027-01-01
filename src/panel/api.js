import { numeroWhatsApp, simplificar } from "../texto.js"
import { enCostaRica, fechaLegible, sumarDias } from "../tiempo.js"
import { aprobar, deshacer, historial, proponer } from "./cambios.js"
import { Aviso, cargarCatalogos, CATALOGOS, parecidos } from "./catalogo.js"
import { cierre, completarPagos, cuentas, ranking, resumen } from "./cuentas.js"
import { administrarEnlace, ajustar, atenderCliente, descartar, escribirCliente, esperanRespuesta, resolverSolicitud, responderPedido, traducirRespuesta, verControl, verHoteles } from "./control.js"
import { autorizarOperacion, esDueno, guardarOperacion, guardarReparto, verOperacion, verReparto } from "./operacion.js"
import { anotar, sinAutor, verIngresadas, verOrigen } from "./ingresadas.js"
import { eliminarReserva, recuperarReserva, vaciarEliminadas, verEliminar } from "./eliminar.js"
import { guardarEntradas, leerPasaporte, marcarCompra, verEntradas } from "./entradas.js"
import { refrescar } from "../refrescar.js"
import { clientesEsperando } from "../espera.js"
import { empujar, guardarAparato, llavePublica, quitarAparato, timbrar } from "../empuje.js"
import { cambiarEquipo, enlaceDelMapa, verEnlaceMapa, verMapa } from "../mapa.js"
import { escuchar } from "./voz.js"
import { semanaPasada } from "../manana.js"
import { marcarAbierto, resumenDelDia, verEnvios } from "../operacion.js"
import { consultar } from "./consulta.js"
import { planear } from "./plan.js"
import { cambiarPrecio, verPrecios } from "./precios.js"
import { buscarReservas, filtroUtil, leerReservas, tablaReservas } from "./reservas.js"
import { mostrar, NOMBRES } from "./valores.js"
import { agendar, cambiarAgregada, responderCupo, verAuditoria } from "./historial.js"

const FILAS_VISIBLES = 60

const json = (datos, estado = 200) =>
  Response.json(datos, { status: estado, headers: { "Cache-Control": "no-store" } })

function verCatalogo(catalogos, { catalogo, nombre }) {
  const definicion = CATALOGOS[catalogo]
  if (!definicion) throw new Aviso("¿Qué quieres ver: tours, guías, choferes, hoteles o agentes?")
  const filas = nombre?.trim() ? parecidos(catalogos[catalogo], nombre) : catalogos[catalogo]
  if (!filas.length) throw new Aviso(`No encontré "${nombre}" en Epic.`)
  const campos = Object.entries(definicion.campos)
  return {
    texto: `${filas.length} ${filas.length === 1 ? "resultado" : "resultados"}.`,
    tabla: {
      columnas: campos.map(([campo]) => NOMBRES[campo]),
      filas: filas.map((fila) => campos.map(([, campo]) => mostrar(catalogos, campo, fila[campo.col]))),
    },
  }
}

const respuestaCliente = (faltan) =>
  `¡Gracias por contactar a Epic Adventures! Para revisar la disponibilidad, ¿nos confirmas estos datos? ${faltan.join(", ")}.`

/** El número del dueño está en su ficha de guía. Sin una sola ficha clara, WhatsApp pregunta a quién enviarlo. */
function telefonoDueno(env, catalogos, usuario, nombre) {
  if (!nombre || !esDueno(env, usuario)) return null
  const fichas = catalogos.guia.filter(({ name, active }) => active && !name.includes("&") && simplificar(name).split(" ")[0] === simplificar(nombre))
  return fichas.length === 1 ? numeroWhatsApp(fichas[0].phone) : null
}

/** "Mándame la operación al WhatsApp" es un mensaje para quien escribe, aunque el modelo solo oiga "operación". */
const esParaMi = (texto) => /wh?at?s+\s?a+p+|[wg]u?asap/i.test(texto) && /operaci|salidas/i.test(texto) && /me\b|\bmi\b/i.test(texto) && !/gu[ií]a/i.test(texto)

/** A los guías les llega desde la operación, con la autorización del dueño. */
const esParaGuias = (texto) => /gu[ií]as\b/i.test(texto) && !/me\b|\bmi\b/i.test(texto)

/** En inglés, más corta o en otro tono: la escribe el modelo. Lo demás, solo si ya se la dieron y la quieren distinta. */
const pideOtraForma = (conversacion) =>
  /ingl[eé]s|english|franc[eé]s|traduc|m[aá]s (?:cort|breve|simple|larg|formal)|tono|formato/i.test(conversacion.at(-1).content) ||
  (conversacion.some(({ role, content }) => role === "assistant" && content.startsWith("Operación del")) &&
    /resum|detall|por gu[ií]a|por chofer|\bsolo\b|\bsin\b|\bcon\b|cambi/i.test(conversacion.at(-1).content))

/** "Escríbele un mensaje a César" pide redactar, no abrir el WhatsApp de quien escribe. */
const pideRedactar = (texto) => /mensaje|escr[ií]b|redact/i.test(texto) && !/wh?at?s+\s?a+p+|[wg]u?asap/i.test(texto)

export async function ejecutar(env, catalogos, plan, usuario, ahora, nombre, conversacion) {
  const utiles = (Array.isArray(plan.cambios) ? plan.cambios : []).filter(
    (cambio) => cambio?.accion && (cambio.campos?.length || cambio.accion === "marcar_pago"),
  )
  // Un cambio con todos sus datos vale más que la etiqueta que le puso el modelo.
  const intencion = plan.intencion === "operacion" && utiles.length ? "cambiar" : plan.intencion
  switch (intencion) {
    case "cambiar":
      return { propuesta: await proponer(env, catalogos, utiles, usuario, ahora) }
    case "buscar_reservas": {
      const filtro = { ...plan.filtro }
      filtro.desde ||= plan.desde
      filtro.hasta ||= plan.hasta
      const filas = await buscarReservas(env, catalogos, filtro)
      if (!filas.length) return { texto: "No hay reservas así en Epic." }
      const visibles = filas.length > FILAS_VISIBLES ? filas.slice(-FILAS_VISIBLES) : filas
      const personas = filas.reduce((suma, { people }) => suma + people, 0)
      return {
        texto: `${filas.length} ${filas.length === 1 ? "reserva" : "reservas"}, ${personas} ${personas === 1 ? "pasajero" : "pasajeros"}.${visibles.length < filas.length ? ` Te muestro las ${FILAS_VISIBLES} más recientes.` : ""}`,
        tabla: tablaReservas(catalogos, visibles),
      }
    }
    case "eliminar": {
      const filtro = filtroUtil({ estado: "todas", ...filtroUtil(plan.filtro) })
      if (Object.keys(filtro).length < 2) return { texto: "¿Cuál reserva quieres eliminar? Dime el código o el cliente.", irAEliminar: true }
      const filas = await buscarReservas(env, catalogos, filtro)
      if (!filas.length) return { texto: "No hay reservas así en Epic." }
      return { texto: filas.length === 1 ? "¿La elimino? Confírmalo aquí." : "Encontré varias. Elimina solo la que quieras.", eliminar: filas.slice(-20).map(({ id }) => id) }
    }
    case "ver_catalogo":
      return verCatalogo(catalogos, plan)
    case "resumen":
      return resumen(env, catalogos, { desde: plan.desde ?? plan.filtro?.desde, hasta: plan.hasta ?? plan.filtro?.hasta }, ahora)
    case "ranking":
      return ranking(env, catalogos, plan, ahora)
    case "deuda":
      return cuentas(env, catalogos, { persona: plan.nombre, tipo: plan.catalogo, desde: plan.desde, hasta: plan.hasta }, ahora)
    case "cierre":
      return cierre(env, catalogos, plan.desde && plan.hasta ? { desde: plan.desde, hasta: plan.hasta } : semanaPasada(ahora))
    case "operacion": {
      const fecha = plan.desde ?? plan.filtro?.desde ?? sumarDias(enCostaRica(ahora).fecha, 1)
      const resumido = await resumenDelDia(env, fecha)
      if (!resumido) return { texto: `No hay salidas confirmadas el ${fechaLegible(fecha)}.` }
      return { operacion: fecha, texto: resumido.replaceAll("*", ""), escrito: true }
    }
    case "whatsapp": {
      const fecha = plan.desde ?? plan.filtro?.desde ?? sumarDias(enCostaRica(ahora).fecha, 1)
      const resumido = await resumenDelDia(env, fecha)
      if (!resumido) return { texto: `No hay salidas confirmadas el ${fechaLegible(fecha)}.` }
      return {
        texto: "Aquí está el resumen. Toca el botón y WhatsApp se abre con el mensaje escrito, solo falta enviarlo.",
        whatsapp: { texto: resumido, telefono: telefonoDueno(env, catalogos, usuario, nombre) },
      }
    }
    default:
      if (intencion === "responder" && plan.mensaje?.trim()) return { texto: plan.mensaje.trim() }
      return consultar(env, catalogos, conversacion, plan, ahora)
  }
}

function leerConversacion(entrada) {
  if (!Array.isArray(entrada) || !entrada.length) throw new Aviso("Escribe qué necesitas.")
  const lista = entrada.slice(-7).map(({ rol, texto }) => ({
    role: rol === "agente" ? "assistant" : "user",
    content: String(texto ?? "")
      .slice(0, 6000)
      .replace(/(?:\d[ -]?){13,19}/g, "[número oculto]"),
  }))
  if (lista.at(-1).role !== "user" || !lista.at(-1).content.trim()) throw new Aviso("Escribe qué necesitas.")
  return lista
}

const rutas = {
  async "POST chat"({ env, catalogos, usuario, nombre, ahora, cuerpo }) {
    const conversacion = leerConversacion(cuerpo.mensajes)
    // Si el plan no se entiende, igual se intenta una respuesta escrita.
    const plan = await planear(env, catalogos, conversacion, ahora).catch(() => ({ intencion: "consultar" }))
    if (plan.intencion !== "cambiar" && esParaMi(conversacion.at(-1).content)) plan.intencion = "whatsapp"
    else if (plan.intencion === "whatsapp" && esParaGuias(conversacion.at(-1).content)) plan.intencion = "operacion"
    if (plan.intencion === "whatsapp" && pideRedactar(conversacion.at(-1).content)) plan.intencion = "consultar"
    if (plan.intencion === "operacion" && pideOtraForma(conversacion)) plan.intencion = "consultar"
    try {
      return await ejecutar(env, catalogos, completarPagos(catalogos, plan, conversacion.at(-1).content, ahora), usuario, ahora, nombre, conversacion)
    } catch (error) {
      if (error.faltan) return { texto: error.message, copiar: respuestaCliente(error.faltan) }
      if (error instanceof Aviso || plan.intencion !== "consultar") throw error
      throw new Aviso("La inteligencia artificial no respondió. Inténtalo otra vez en un momento.")
    }
  },
  async "POST aprobar"({ env, usuario, ahora, cuerpo }) {
    const respuesta = await aprobar(env, cuerpo, usuario, ahora)
    await refrescar(env)
    return respuesta
  },
  async "POST deshacer"({ env, ahora, cuerpo }) {
    const respuesta = await deshacer(env, cuerpo, ahora)
    await refrescar(env)
    return respuesta
  },
  "GET operacion": ({ env, catalogos, ahora, url }) => verOperacion(env, catalogos, url.searchParams.get("fecha"), ahora),
  async "POST operacion"({ env, catalogos, usuario, ahora, cuerpo }) {
    const respuesta = await guardarOperacion(env, catalogos, cuerpo, usuario, ahora)
    await refrescar(env)
    return respuesta
  },
  async "POST autorizar"({ env, catalogos, usuario, ahora, cuerpo }) {
    const respuesta = await autorizarOperacion(env, catalogos, cuerpo, usuario, ahora)
    await refrescar(env)
    return respuesta
  },
  async "POST abierto"({ env, usuario, ahora, cuerpo }) {
    if (!esDueno(env, usuario)) throw new Aviso("Solo el dueño envía la operación.")
    await marcarAbierto(env, String(cuerpo.fecha), String(cuerpo.guia), ahora)
    return {}
  },
  "GET envios": async ({ env, usuario, url }) => ({
    ...(await verEnvios(env, String(url.searchParams.get("fecha")))),
    dueno: esDueno(env, usuario),
  }),
  "GET reparto": ({ env, catalogos, ahora }) => verReparto(env, catalogos, ahora),
  async "POST reparto"({ env, catalogos, usuario, ahora, cuerpo }) {
    const respuesta = await guardarReparto(env, catalogos, cuerpo, usuario, ahora)
    await refrescar(env)
    return respuesta
  },
  "GET control": ({ env, catalogos, usuario, ahora }) => verControl(env, catalogos, usuario, ahora),
  "POST preguntar": ({ env, catalogos, usuario, ahora, cuerpo }) => escribirCliente(env, catalogos, cuerpo, usuario, ahora),
  "POST traducir": ({ env, ahora, cuerpo }) => traducirRespuesta(env, cuerpo, ahora),
  "POST atender": ({ env, catalogos, usuario, nombre, ahora, cuerpo }) => atenderCliente(env, catalogos, cuerpo, usuario, nombre, ahora),
  "POST descartar": ({ env, catalogos, usuario, ahora, cuerpo }) => descartar(env, catalogos, cuerpo, usuario, ahora),
  "POST ajuste": ({ env, catalogos, usuario, ahora, cuerpo }) => ajustar(env, catalogos, cuerpo, usuario, ahora),
  "GET hoteles": ({ env, catalogos, usuario }) => verHoteles(env, catalogos, usuario),
  "POST enlace": ({ env, catalogos, usuario, ahora, cuerpo }) => administrarEnlace(env, catalogos, cuerpo, usuario, ahora),
  async "POST recibida"({ env, catalogos, usuario, nombre, ahora, cuerpo }) {
    const respuesta = await responderPedido(env, catalogos, cuerpo, usuario, nombre, ahora)
    await refrescar(env)
    return respuesta
  },
  "POST solicitud": ({ env, catalogos, usuario, nombre, ahora, cuerpo }) => resolverSolicitud(env, catalogos, cuerpo, usuario, nombre, ahora),
  "POST voz": ({ env, catalogos, ahora, cuerpo }) => escuchar(env, catalogos, cuerpo, ahora),
  "GET avisos": async ({ env }) => ({ llave: await llavePublica(env) }),
  /** El primer aviso sale al activar: así la persona comprueba en el momento que le suena. */
  async "POST avisos"({ env, usuario, nombre, ahora, cuerpo }) {
    // El teléfono cuenta cuántas veces sonó y si quitó el aviso anterior.
    if (cuerpo.sono) {
      console.log(JSON.stringify({ evento: "aviso:toques", sonaron: Number(cuerpo.sono.sonaron), quedan: cuerpo.sono.quedan ?? null }))
      return { ok: true }
    }
    if (cuerpo.quitar) {
      await quitarAparato(env, cuerpo.quitar)
      return {}
    }
    if (cuerpo.probar) {
      const sonaron = await timbrar(env, { titulo: "Prueba: nueva reserva de un hotel", texto: `Un solo mensaje que suena tres veces. La envió ${nombre}.`, url: "/asistente?hoteles", etiqueta: `prueba-${ahora}` })
      if (!sonaron) throw new Aviso("No le llegó a ningún teléfono. Activa los avisos en el tuyo.")
      return { sonaron }
    }
    const aparato = await guardarAparato(env, cuerpo.suscripcion, usuario, ahora)
    if (!aparato) throw new Aviso("Este aparato no acepta avisos.")
    if (aparato.nuevo && !(await empujar(env, { titulo: "Avisos activados", texto: "Aquí te llegará cada reserva nueva y cada cambio que pidan los hoteles.", url: "/asistente?hoteles", etiqueta: "prueba" }, aparato.endpoint)))
      throw new Aviso("El aviso de prueba no salió. Inténtalo otra vez en un momento.")
    return {}
  },
  "GET entradas": ({ env, catalogos, ahora }) => verEntradas(env, catalogos, ahora),
  "POST pasaporte": ({ env, ahora, cuerpo }) => leerPasaporte(env, cuerpo, ahora),
  async "POST entradas"({ env, catalogos, ahora, cuerpo }) {
    const respuesta = await guardarEntradas(env, catalogos, cuerpo, ahora)
    await refrescar(env)
    return respuesta
  },
  "POST compra": ({ env, catalogos, usuario, ahora, cuerpo }) => marcarCompra(env, catalogos, cuerpo, usuario, ahora),
  async "GET mapa"({ env, usuario, ahora }) {
    const dueno = esDueno(env, usuario)
    return { ...(await verMapa(env, ahora)), dueno, ...(dueno && { enlace: await enlaceDelMapa(env, usuario, ahora) }) }
  },
  /** El mapa del kayak dentro de Epic: lo ve quien tiene acceso al sistema. La salida se mueve desde el enlace del dueño. */
  "GET kayak": ({ env, ahora }) => verEnlaceMapa(env, ahora),
  async "POST enlace_mapa"({ env, usuario, ahora }) {
    if (!esDueno(env, usuario)) throw new Aviso("Solo el dueño cambia este enlace.")
    return { enlace: await enlaceDelMapa(env, usuario, ahora, true) }
  },
  async "POST equipo"({ env, usuario, ahora, cuerpo }) {
    if (!esDueno(env, usuario)) throw new Aviso("Solo el dueño cambia los enlaces.")
    return { ...(await cambiarEquipo(env, cuerpo, ahora)), dueno: true, enlace: await enlaceDelMapa(env, usuario, ahora) }
  },
  "GET eliminar": ({ env, catalogos, ahora }) => verEliminar(env, catalogos, ahora),
  async "POST eliminar"({ env, catalogos, usuario, ahora, cuerpo }) {
    const { texto } = cuerpo.recuperar ? await recuperarReserva(env, cuerpo, ahora) : await eliminarReserva(env, cuerpo, usuario, ahora)
    await refrescar(env)
    return { texto, ...(await verEliminar(env, catalogos, ahora)) }
  },
  "GET precios": ({ env, usuario }) => verPrecios(env, usuario),
  async "POST precio"({ env, usuario, ahora, cuerpo }) {
    const respuesta = await cambiarPrecio(env, cuerpo, usuario, ahora)
    await refrescar(env)
    return respuesta
  },
  "GET ingresadas": ({ env }) => verIngresadas(env),
  "GET origen": async ({ env, url }) => ({ origen: await verOrigen(env, { id: url.searchParams.get("id"), codigo: url.searchParams.get("codigo") }) }),
  "GET auditoria": ({ env, catalogos, usuario }) => verAuditoria(env, catalogos, usuario),
  async "POST agendar"({ env, catalogos, usuario, nombre, ahora, cuerpo }) {
    await agendar(env, catalogos, cuerpo, usuario, nombre, ahora)
    await refrescar(env)
    return verControl(env, catalogos, usuario, ahora)
  },
  async "POST agregada"({ env, catalogos, usuario, ahora, cuerpo }) {
    await cambiarAgregada(env, cuerpo, usuario, ahora)
    await refrescar(env)
    return verAuditoria(env, catalogos, usuario)
  },
  async "POST cupo"({ env, catalogos, usuario, nombre, ahora, cuerpo }) {
    await responderCupo(env, cuerpo, usuario, nombre, ahora)
    await refrescar(env)
    return verAuditoria(env, catalogos, usuario)
  },
  "GET historial": async ({ env }) => ({ cambios: await historial(env) }),
  async "GET hoy"({ env, catalogos, ahora }) {
    await vaciarEliminadas(env, ahora)
    const manana = sumarDias(enCostaRica(ahora).fecha, 1)
    const [hoy, filas, { autorizada, envios }, hoteles, clientes] = await Promise.all([
      resumen(env, catalogos, {}, ahora),
      leerReservas(env, manana, manana),
      verEnvios(env, manana),
      esperanRespuesta(env),
      clientesEsperando(env, ahora),
    ])
    const salen = filas.some(({ status }) => status === "confirmed")
    return { ...hoy, hoteles, clientes: clientes.length, porAutorizar: salen && (!autorizada || envios.some(({ estado }) => estado === "por_autorizar")) }
  },
  async "GET correos"({ env }) {
    const { results } = await env.DB.prepare(
      `SELECT asunto || char(10) || cuerpo AS texto, recibido_en AS recibido FROM agente_correos
       WHERE estado <> 'descartado' ORDER BY recibido_en DESC LIMIT 8`,
    ).all()
    return { correos: results }
  },
}

async function sesion(epic, peticion, entorno, ctx) {
  const url = new URL("/api/auth/get-session", peticion.url)
  const respuesta = await epic.fetch(new Request(url, { headers: { cookie: peticion.headers.get("cookie") ?? "" } }), entorno, ctx)
  return respuesta.ok ? (await respuesta.json())?.user : null
}

/** Epic no guarda quién ingresa una reserva: al terminar su formulario, se anota a quien tiene la sesión. */
export async function anotarAutor(epic, env, peticion, entorno, ctx, desde) {
  try {
    const nuevas = await sinAutor(env, desde)
    if (!nuevas.length) return
    const usuario = await sesion(epic, peticion, entorno, ctx)
    if (usuario?.organizationId !== env.ORGANIZACION_ID) return
    await env.DB.batch(nuevas.map((id) => anotar(env, id, usuario.email, Date.now())))
  } catch (error) {
    console.error(JSON.stringify({ evento: "autor:falla", error: String(error) }))
  }
}

/** Las rutas del panel. Cada una comprueba la sesión de Epic, como sus propias acciones. */
export async function atender(epic, env, peticion, entorno, ctx) {
  const url = new URL(peticion.url)
  const ruta = rutas[`${peticion.method} ${url.pathname.replace("/api/agente/", "")}`]
  if (!ruta) return json({ error: "No existe" }, 404)
  if (peticion.method === "POST") {
    const mismoSitio = peticion.headers.get("origin") === url.origin
    if (!mismoSitio || !peticion.headers.get("content-type")?.startsWith("application/json")) return json({ error: "No permitido" }, 403)
  }
  const usuario = await sesion(epic, peticion, entorno, ctx)
  if (!usuario || usuario.organizationId !== env.ORGANIZACION_ID) return json({ error: "Vuelve a iniciar sesión en Epic." }, 401)
  try {
    const cuerpo = peticion.method === "POST" ? await peticion.json() : null
    const catalogos = await cargarCatalogos(env)
    return json(await ruta({ env, catalogos, usuario: usuario.email, nombre: usuario.name?.trim().split(/\s+/)[0] || "Epic", ahora: Date.now(), cuerpo, url }))
  } catch (error) {
    if (error instanceof Aviso) return json({ aviso: error.message, opciones: error.opciones })
    console.error(JSON.stringify({ evento: "panel:falla", ruta: url.pathname, error: String(error?.stack ?? error).slice(0, 800) }))
    return json({ error: "No se pudo completar. Inténtalo otra vez." }, 500)
  }
}
