import { leerAjuste, loNuevo, solicitudDe } from "./clientes.js"
import { timbrar } from "./empuje.js"
import { leerReserva } from "./ia.js"
import { refrescar } from "./refrescar.js"
import { pedidosDe } from "./responder.js"
import { simplificar } from "./texto.js"
import { fechaLegible, momentoSalida } from "./tiempo.js"
import { delCatalogo, estaCerrado, hechosDe } from "./tours.js"

/** Más personas de las que lleva un solo guía. */
const GRUPO_GRANDE = 15
const ANTICIPACION = 12 * 60 * 60 * 1000

const nocheEnviada = async (env, fecha) =>
  Boolean(await env.DB.prepare("SELECT fecha FROM agente_noches WHERE fecha = ?1 UNION SELECT fecha FROM agente_autorizaciones WHERE fecha = ?1").bind(fecha).first())

const autorizado = (env, remitente) =>
  (env.REMITENTES ?? "")
    .split(",")
    .map((valor) => valor.trim().toLowerCase())
    .filter(Boolean)
    .some((valor) => (valor.includes("@") ? remitente === valor : remitente.endsWith(`@${valor}`)))

async function repetida(env, datos, tour) {
  const { results } = await env.DB.prepare(
    `SELECT code, customer_name, note, people FROM reservations WHERE organization_id = ? AND date = ? AND tour_id = ?
     AND status <> 'cancelled'`,
  )
    .bind(env.ORGANIZACION_ID, datos.fecha, tour.id)
    .all()
  const palabras = (nombre) => simplificar(nombre ?? "").split(" ")
  const nombre = palabras(datos.cliente)
  // "Ana Pérez" y "Ana Perez Mora" son la misma persona, y "Ana" también si van las mismas personas; el correo o el teléfono también la delatan.
  return results.find(({ customer_name, note, people }) => {
    const otro = palabras(customer_name)
    const [corto, largo] = nombre.length < otro.length ? [nombre, otro] : [otro, nombre]
    const mismoDato = [datos.correo, datos.telefono].some((dato) => dato && note?.toLowerCase().includes(dato.toLowerCase()))
    const incluido = corto.every((palabra) => largo.includes(palabra))
    return mismoDato || (incluido && (corto.length > 1 || corto.length === largo.length || people === datos.personas))
  })
}

/** Que la hora esté escrita en el correo: un modelo puede inventar la que falta. */
function horaEscrita(cuerpo, hora) {
  const [horas, minutos] = hora.split(":")
  const h = `(?<!\\d)0?(?:${Number(horas)}|${Number(horas) % 12 || 12})`
  const suelta = minutos === "00" ? `|${h}\\s*[ap]\\.?\\s?m` : ""
  return new RegExp(`${h}\\s?[:.h]\\s?${minutos}(?!\\d)${suelta}`, "i").test(cuerpo)
}

/** Que la hora sea la única que Epic le ofreció para ese tour: así un "sí, resérvenlo" basta. */
function horaOfrecida(hablado, tour, hora) {
  if (!hablado?.ofrecido) return false
  const nombres = [hechosDe(tour)?.en, hechosDe(tour)?.es, tour.name].filter(Boolean).map((nombre) => nombre.toLowerCase())
  const suyas = hablado.ofrecido.split("\n").filter((linea) => !hablado.varios || nombres.some((nombre) => linea.toLowerCase().includes(nombre))).join("\n")
  const horas = new Set([...suyas.matchAll(/(\d{1,2}):(\d{2})(?:\s*([ap])\.?\s?m)?/gi)].map(([escrita, h, m, mitad]) => (mitad ? `${String((Number(h) % 12) + (mitad.toLowerCase() === "p" ? 12 : 0)).padStart(2, "0")}:${m}` : escrita)))
  return horas.size === 1 && horas.has(hora)
}

/** Que el tour ya haya salido otras veces cerca de esa hora: el cliente la elige sin saber el horario. */
async function horaHabitual(env, tour, hora) {
  if (/noct/i.test(tour.name) && hora < "16:00") return false
  const minutos = (campo) => `(substr(${campo}, 1, 2) * 60 + substr(${campo}, 4, 2))`
  const fila = await env.DB.prepare(
    `SELECT count(*) AS veces FROM reservations WHERE organization_id = ?1 AND tour_id = ?2
     AND status <> 'cancelled' AND abs(${minutos("time")} - ${minutos("?3")}) <= 15`,
  )
    .bind(env.ORGANIZACION_ID, tour.id, hora)
    .first()
  return fila.veces >= 2
}

async function motivoDeRevision(env, correo, datos, tour, ahora, hablado) {
  if (!datos) return "No se pudo leer el correo."
  if (datos.tipo === "otro") return "No parece una reserva nueva."
  if (datos.tours.length > 1) return `Pide varios tours: ${datos.tours.join(", ")}.`
  const falta = [
    [tour, datos.tours[0] ? `tour en el catálogo (escribió "${datos.tours[0]}")` : "tour"],
    [datos.fecha, "fecha"],
    [datos.hora, "hora"],
    [datos.cliente, "nombre"],
    [datos.personas, "cantidad de personas"],
  ].flatMap(([valor, nombre]) => (valor ? [] : [nombre]))
  if (falta.length) return `Falta: ${falta.join(", ")}.`
  const salida = momentoSalida(datos.fecha, datos.hora)
  if (!salida) return "La fecha o la hora no son válidas."
  if (salida <= ahora) return "La salida ya pasó."
  if (estaCerrado(tour, datos.fecha)) return "El parque cierra los martes."
  if (!horaEscrita(hablado?.cliente ?? correo.cuerpo, datos.hora) && !horaOfrecida(hablado, tour, datos.hora)) return "La hora no está clara en el correo."
  if (!hablado && !autorizado(env, correo.remitente)) return "El remitente no está autorizado."
  if (!(await horaHabitual(env, tour, datos.hora))) return `${tour.name} no suele salir a las ${datos.hora}.`
  if (datos.duda) return datos.duda
  if (datos.personas > GRUPO_GRANDE) return `Es un grupo de ${datos.personas} personas: confirma cupo y guías.`
  const igual = await repetida(env, datos, tour)
  if (igual) return `Parece repetida: ya existe la reserva ${igual.code} de ${igual.customer_name}.`
  if (salida - ahora < ANTICIPACION || (await nocheEnviada(env, datos.fecha)))
    return "La operación de ese día ya se preparó o la salida está muy cerca. Regístrala y avisa al guía."
  return null
}

const cerrar = (env, id, estado, motivo, datos, reserva, ahora) =>
  env.DB.prepare(
    `UPDATE agente_correos SET estado = ?, motivo = ?, datos = ?, reserva_id = ?, procesado_en = ?
     WHERE id = ? AND estado = 'pendiente'`,
  ).bind(estado, motivo, JSON.stringify(datos), reserva, ahora, id)

/** Una reserva por tour. Todas entran juntas o ninguna. */
function crear(env, correo, datos, pedidos, hotel, ahora, solicitudes = []) {
  const ids = pedidos.map((_, i) => `res_agente_${correo.id}${i ? `_${i + 1}` : ""}`)
  const nota = [
    "Reserva creada por el agente desde un correo.",
    datos.telefono && `Teléfono: ${datos.telefono}.`,
    datos.correo && `Correo: ${datos.correo}.`,
    datos.notas,
  ]
  // El consecutivo se calcula dentro del INSERT: dos altas a la vez no toman el mismo.
  return env.DB.batch([
    ...pedidos.map(({ tour, fecha, hora, personas }, i) =>
      env.DB.prepare(
        `INSERT INTO reservations (id, organization_id, code, date, time, customer_name, people,
           tour_id, hotel_id, pickup_point, note, payment_pending, status, net_rate_cents)
         SELECT ?1, ?2, 'T' || (coalesce(max(cast(substr(code, 2) AS integer)), 0) + 1),
           ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, 'confirmed', (SELECT coalesce(max(price_cents), 0) FROM tours WHERE id = ?7)
         FROM reservations WHERE organization_id = ?2 AND code LIKE 'T%'`,
      ).bind(ids[i], env.ORGANIZACION_ID, fecha, hora, datos.cliente, personas, tour.id, hotel?.id ?? null, hotel ? null : datos.hotel, nota.filter(Boolean).join(" ")),
    ),
    cerrar(env, correo.id, "reservado", null, { ...datos, reservas: ids }, ids[0], ahora),
    ...solicitudes.map((id) => env.DB.prepare("UPDATE agente_correos SET estado = 'reservado', motivo = NULL, reserva_id = ? WHERE id = ? AND estado = 'revisar'").bind(ids[0], id)),
  ])
}

/** Avisa que ya está en Epic. Si nadie le confirma al cliente, vuelve a sonar con los que esperan. */
async function anunciar(env, correo, datos, pedidos, ahora) {
  await refrescar(env)
  const confirma = (await leerAjuste(env, "responder_solo"))?.valor === "si"
  await timbrar(env, {
    titulo: `${pedidos.length > 1 ? `${pedidos.length} reservas` : "Reserva"} de la página: ${datos.cliente}`,
    texto: `${pedidos.map(({ tour, fecha, hora, personas }) => `${personas} pax. ${tour.name}, ${fechaLegible(fecha)}, ${hora}`).join(". ")}. Ya está en Epic.${confirma ? "" : " Falta confirmarle al cliente."}`,
    url: `/asistente?control=${correo.id}`, etiqueta: "clientes",
  })
  await env.DB.prepare("UPDATE agente_correos SET sono_en = ?, avisos = 1 WHERE id = ?").bind(ahora, correo.id).run()
}

const descartar = (env, correo, motivo, ahora) =>
  env.DB.batch([cerrar(env, correo.id, "descartado", motivo, null, null, ahora), env.DB.prepare("UPDATE agente_correos SET cuerpo = '' WHERE id = ?").bind(correo.id)])

const MES = 30 * 86_400_000
/** Lo que falta por atender de un cliente, y todo lo que se ha dicho con él, en orden. */
async function conversacion(env, cliente, correo) {
  const [{ results: filas }, { results: dichos }] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM agente_correos WHERE lower(json_extract(datos, '$.correo')) = ? AND id <> ? AND recibido_en BETWEEN ? AND ? ORDER BY recibido_en").bind(cliente, correo.id, correo.recibido_en - MES, correo.recibido_en),
    env.DB.prepare("SELECT * FROM agente_preguntas WHERE destino = ? AND enviada_en BETWEEN ? AND ? AND texto IS NOT NULL ORDER BY enviada_en").bind(cliente, correo.recibido_en - MES, correo.recibido_en),
  ])
  const previas = filas.map((fila) => ({ ...fila, datos: JSON.parse(fila.datos) })).filter(({ datos }) => datos.tipo !== "publicidad")
  const hecha = previas.findLast(({ estado }) => estado === "reservado")?.recibido_en ?? 0
  const pendientes = previas.filter(({ estado, datos }) => estado === "revisar" && datos.tipo !== "respuesta")
  const respuestas = previas.filter(({ datos, recibido_en }) => datos.tipo === "respuesta" && datos.pedidos && recibido_en > hecha)
  const partes = [
    ...pendientes.map(({ recibido_en, cuerpo, datos }) => ({ en: recibido_en, de: "cliente", texto: datos.respuesta ?? cuerpo })),
    ...respuestas.map(({ recibido_en, datos }) => ({ en: recibido_en, de: "cliente", texto: datos.respuesta })),
    ...dichos.map(({ enviada_en, texto }) => ({ en: enviada_en, de: "epic", texto })),
  ].sort((a, b) => a.en - b.en)
  return { previas, pendientes, respuestas, partes, ofrecido: dichos.at(-1)?.texto ?? null }
}

/** Un cliente que contesta: si confirma con todo claro, la reserva se hace. Si no, espera con lo que pregunta. */
async function atenderRespuesta(env, correo, cliente, { previas, pendientes, respuestas, partes, ofrecido }, catalogo, ahora) {
  const escrito = loNuevo(correo.cuerpo).slice(0, 1500)
  const base = previas.at(-1).datos
  let leido = null
  try {
    const citado = correo.cuerpo.slice(correo.cuerpo.indexOf(escrito) + escrito.length).trim().slice(0, 2500)
    leido = await leerReserva(env, {
      asunto: pendientes[0]?.asunto ?? correo.asunto,
      cuerpo: [
        ...partes.map(({ de, texto }) => (de === "epic" ? `Epic answered:\n${texto}` : texto)),
        ...(ofrecido ? [] : [`Earlier messages quoted below the reply (some are from Epic):\n${citado}`]),
        `Later reply from the same customer, which completes the request:\n${escrito}`,
      ].join("\n\n").slice(-9000),
    })
  } catch (error) {
    // Sin la IA igual suena en el teléfono, con lo que escribió tal cual.
    console.error(JSON.stringify({ evento: "respuesta:ia", error: String(error) }))
  }
  const abierto = pendientes.length || respuestas.length
  if (!abierto && (leido?.tipo === "publicidad" || (escrito.length < 160 && !/[?¿\d]/.test(escrito) && !leido?.acepta && !leido?.preguntas.length && /\b(thank|thanks|perfect|great|gracias|perfecto|excelente)\b/i.test(escrito)))) return descartar(env, correo, "Solo da las gracias.", ahora)
  const antes = pedidosDe([...pendientes, ...respuestas.slice(-1)].sort((a, b) => a.recibido_en - b.recibido_en), catalogo.tours)
  const elegidas = (leido?.salidas ?? []).map((una) => ({ ...una, id: delCatalogo(catalogo.tours, una.tour)?.id })).filter(({ id }) => id)
  const repetido = (uno) => antes.filter(({ tour }) => tour && tour.id === uno.tour?.id).length > 1
  // Pidió el mismo tour para varios días y elige uno: los demás ya no cuentan.
  const elegido = (uno) => !repetido(uno) || !elegidas.some(({ id, fecha }) => id === uno.tour.id && antes.some((otro) => otro.tour?.id === id && otro.fecha === fecha)) || elegidas.some(({ id, fecha }) => id === uno.tour.id && fecha === uno.fecha)
  const dia = (fecha) => fecha && new RegExp(`(?<!\\d)0?${Number(fecha.slice(8))}(?!\\d)`).test(escrito)
  /** Una fecha nueva solo vale si el cliente escribió ese día. */
  const conLoNuevo = (uno) => {
    const suyas = elegidas.filter(({ id }) => id === uno.tour?.id)
    const una = suyas.find(({ fecha }) => fecha === uno.fecha) ?? suyas[0]
    const fecha = una?.fecha ?? (antes.length === 1 ? leido?.fecha : null)
    return { tour: uno.escrito, fecha: fecha && (fecha === uno.fecha || dia(fecha)) ? fecha : (uno.fecha ?? null), hora: una?.hora ?? (antes.length === 1 ? leido?.hora : null) ?? uno.hora ?? null, personas: leido?.personas ?? uno.personas ?? null }
  }
  const nuevos = elegidas.filter(({ id }) => !antes.some(({ tour }) => tour?.id === id)).map((una) => ({ escrito: una.tour, tour: { id: una.id }, fecha: una.fecha }))
  const pedidos = [...antes.filter(elegido), ...nuevos].map(conLoNuevo)
  const datos = {
    ...base, tipo: "respuesta", respuesta: escrito.slice(0, 600), traduccion: leido?.idioma === "es" ? null : (leido?.traduccion ?? null), preguntas: leido?.preguntas, idioma: leido?.idioma ?? base.idioma, reservas: undefined,
    tours: pedidos.map(({ tour }) => tour), fecha: pedidos.map(({ fecha }) => fecha).filter(Boolean).sort()[0] ?? null, hora: pedidos[0]?.hora ?? null, personas: pedidos[0]?.personas ?? base.personas ?? null, pedidos, duda: leido?.duda ?? null, notas: leido?.notas ?? base.notas ?? null, correo: cliente,
  }
  let motivo = "El cliente escribió otra vez."
  if (leido?.acepta && pedidos.length) {
    const hablado = { cliente: [...partes.filter(({ de }) => de === "cliente").map(({ texto }) => texto), escrito].join("\n"), ofrecido, varios: pedidos.length > 1 }
    const listos = pedidos.map((uno) => ({ ...uno, tour: delCatalogo(catalogo.tours, uno.tour) }))
    const motivos = elegidas.length && listos.some(({ tour }) => !elegidas.some(({ id }) => id === tour?.id)) ? ["No queda claro si quiere todos los tours que pidió."] : []
    for (const uno of listos) {
      const problema = await motivoDeRevision(env, correo, { ...datos, tipo: "reserva", tours: [uno.tour?.name ?? "?"], fecha: uno.fecha, hora: uno.hora, personas: uno.personas }, uno.tour, ahora, hablado)
      if (problema) motivos.push(listos.length > 1 && uno.tour ? `${uno.tour.name}: ${problema}` : problema)
    }
    if (!motivos.length) {
      await crear(env, correo, datos, listos, delCatalogo(catalogo.hoteles, datos.hotel), ahora, pendientes.map(({ id }) => id))
      return anunciar(env, correo, datos, listos, ahora)
    }
    motivo = motivos.every((uno) => uno.startsWith("Falta:")) ? motivos[0] : `Confirmó, pero no la registré. ${[...new Set(motivos)].join(" ")}`
  }
  // El dueño ya tiene ese correo en su buzón: aquí suena en el teléfono, sin mandarle otro.
  await cerrar(env, correo.id, "revisar", motivo, datos, null, ahora).run()
  await env.DB.prepare("UPDATE agente_correos SET avisado_en = ? WHERE id = ?").bind(ahora, correo.id).run()
}

/** Lo que no viene de la página ni de un cliente conocido: alguien que pide un tour escribiendo directo. Lo demás se descarta sin guardar su texto. */
async function sinFormulario(env, correo, catalogo, ahora) {
  if (!correo.remitente || autorizado(env, correo.remitente) || /^(no-?reply|noreply|mailer-daemon|postmaster|notifications?)\b/.test(correo.remitente)) return descartar(env, correo, "Es una respuesta o un reenvío.", ahora)
  if (/^\s*(automatic reply|auto(-| )?reply|auto:|out of office|abwesenheit|respuesta autom)/i.test(correo.asunto)) return descartar(env, correo, "Es una respuesta automática.", ahora)
  const charla = await conversacion(env, correo.remitente, correo)
  if (charla.previas.length) return atenderRespuesta(env, correo, correo.remitente, charla, catalogo, ahora)
  const datos = await leerReserva(env, correo)
  if (datos?.tipo !== "reserva" || !datos.tours.length) return descartar(env, correo, "No es una solicitud de tour.", ahora)
  datos.tour_id = delCatalogo(catalogo.tours, datos.tours[0])?.id ?? null
  datos.correo = correo.remitente
  datos.cliente ??= correo.remitente
  await cerrar(env, correo.id, "revisar", "Escribió directo al correo, sin pasar por la página.", datos, null, ahora).run()
}

/** Cada correo termina en una reserva, en el aviso al dueño o descartado por publicidad. */
export async function procesarCorreos(env, ahora) {
  if (!env.OPENROUTER_API_KEY) return
  const { results: correos } = await env.DB.prepare(
    "SELECT * FROM agente_correos WHERE estado = 'pendiente' ORDER BY recibido_en LIMIT 5",
  ).all()
  if (!correos.length) return
  const catalogo = (tabla) =>
    env.DB.prepare(`SELECT id, name FROM ${tabla} WHERE organization_id = ? AND active = 1`)
      .bind(env.ORGANIZACION_ID)
      .all()
  const [tours, hoteles] = await Promise.all([catalogo("tours"), catalogo("hotels")])
  const deEpic = { tours: tours.results, hoteles: hoteles.results }
  for (const correo of correos) {
    // Las respuestas de una conversación ya empezada no son solicitudes nuevas.
    if (!/^\s*new reservation/i.test(correo.asunto)) {
      const solicitud = await solicitudDe(env, correo)
      if (solicitud && correo.remitente !== solicitud.destino) {
        const datos = { ...JSON.parse(solicitud.datos), tipo: "respuesta", respuesta: loNuevo(correo.cuerpo).slice(0, 600) }
        await cerrar(env, correo.id, "revisar", `Respondieron el correo de Epic desde otra dirección: ${correo.remitente || "remitente sin verificar"}.`, datos, null, ahora).run()
        continue
      }
      if (solicitud) await env.DB.prepare("UPDATE agente_preguntas SET respondida_en = ? WHERE codigo = ?").bind(ahora, solicitud.codigo).run()
      await sinFormulario(env, correo, deEpic, ahora)
      continue
    }
    const datos = await leerReserva(env, correo)
    if (datos?.tipo === "publicidad") {
      await cerrar(env, correo.id, "descartado", "Publicidad.", datos, null, ahora).run()
      continue
    }
    if (/^((test|prueba)\b|asdf( asdf)*$)/.test(simplificar(datos?.cliente ?? ""))) {
      await cerrar(env, correo.id, "descartado", "Es una prueba del formulario.", datos, null, ahora).run()
      continue
    }
    const tour = delCatalogo(tours.results, datos?.tours[0])
    if (datos) datos.tour_id = tour?.id ?? null
    const motivo = await motivoDeRevision(env, correo, datos, tour, ahora)
    if (motivo) await cerrar(env, correo.id, "revisar", motivo, datos, null, ahora).run()
    else {
      const pedidos = [{ tour, fecha: datos.fecha, hora: datos.hora, personas: datos.personas }]
      await crear(env, correo, datos, pedidos, delCatalogo(hoteles.results, datos.hotel), ahora)
      await anunciar(env, correo, datos, pedidos, ahora)
    }
  }
}
