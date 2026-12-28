import { enviarCorreo, puedeAvisar } from "./avisos.js"
import { empujar } from "./empuje.js"
import { aprobar, guardarPropuesta, revisarReserva } from "./panel/cambios.js"
import { Aviso } from "./panel/catalogo.js"
import { leerReservas, nombreDe } from "./panel/reservas.js"
import { refrescar } from "./refrescar.js"
import { escaparHtml, sinDocumentos } from "./texto.js"
import { fechaLegible, momentoSalida } from "./tiempo.js"

const DIA_ENTERO = 86_400_000
const SOLICITUDES_DIARIAS = 60
const recortar = (valor, maximo) => sinDocumentos(valor).replace(/\s+/g, " ").trim().slice(0, maximo)
const salidaDe = ({ date, time }) => momentoSalida(date, time ?? "23:59")

/** La última solicitud de cada reserva, para unirla a cualquier consulta con `r` como la reserva. */
export const ULTIMA = `LEFT JOIN agente_solicitudes s ON s.id = (SELECT id FROM agente_solicitudes
  WHERE reserva_id = r.id AND estado <> 'retirada' ORDER BY enviada_en DESC, rowid DESC LIMIT 1)`
export const COLUMNAS = "s.id AS s_id, s.tipo AS s_tipo, s.datos AS s_datos, s.nota AS s_nota, s.estado AS s_estado, s.por AS s_por, s.respuesta AS s_respuesta, s.recepcionista AS s_quien"

export const comoSolicitud = (fila) =>
  fila.s_id
    ? { id: fila.s_id, tipo: fila.s_tipo, ...JSON.parse(fila.s_datos), nota: fila.s_nota, estado: fila.s_estado, por: fila.s_por, respuesta: fila.s_respuesta, quien: fila.s_quien }
    : null

/** El hotel pide; la reserva no cambia hasta que Epic acepta. Una solicitud nueva reemplaza la que estaba esperando. */
export async function pedirCambio(env, enlace, { solicitud, recepcionista }, ahora) {
  const fila = await env.DB.prepare("SELECT * FROM reservations WHERE id = ? AND hotel_id = ? AND organization_id = ?")
    .bind(String(solicitud.reserva), enlace.hotel_id, env.ORGANIZACION_ID)
    .first()
  if (!fila) throw new Aviso("No encontré esa reserva.")
  const quien = recortar(recepcionista, 60)
  if (quien.length < 2) throw new Aviso("Escribe tu nombre, para saber quién lo pide.")
  if (solicitud.retirar) {
    await env.DB.prepare("UPDATE agente_solicitudes SET estado = 'retirada', respondida_en = ? WHERE reserva_id = ? AND estado = 'pendiente'").bind(ahora, fila.id).run()
    return
  }
  if (fila.status === "cancelled") throw new Aviso("Esa reserva ya está cancelada.")
  if (salidaDe(fila) <= ahora) throw new Aviso("Ese tour ya salió.")
  const nota = recortar(solicitud.nota, 300)
  const datos = {}
  if (solicitud.tipo === "cambiar") {
    const personas = Number(solicitud.personas)
    const salida = momentoSalida(String(solicitud.fecha), String(solicitud.hora))
    if (!salida) throw new Aviso("Escoge la fecha y la hora.")
    if (salida <= ahora) throw new Aviso("Esa fecha y hora ya pasaron.")
    if (salida > ahora + 400 * DIA_ENTERO) throw new Aviso("Revisa el año de la fecha.")
    if (!Number.isInteger(personas) || personas < 1 || personas > 60) throw new Aviso("¿Cuántas personas van?")
    if (solicitud.fecha !== fila.date) datos.fecha = solicitud.fecha
    if (solicitud.hora !== fila.time) datos.hora = solicitud.hora
    if (personas !== fila.people) datos.personas = personas
    if (!Object.keys(datos).length && !nota) throw new Aviso("Cambia la fecha, la hora o las personas, o escribe qué necesitas.")
  } else if (solicitud.tipo !== "cancelar") throw new Aviso("Escoge si quieres cambiar o cancelar.")
  const { n } = await env.DB.prepare("SELECT count(*) AS n FROM agente_solicitudes WHERE codigo = ? AND enviada_en > ?").bind(enlace.codigo, ahora - DIA_ENTERO).first()
  if (n >= SOLICITUDES_DIARIAS) throw new Aviso("Hoy ya se enviaron muchas solicitudes desde este enlace. Escríbele a Epic.")
  const id = `sol_${crypto.randomUUID()}`
  await env.DB.batch([
    env.DB.prepare("UPDATE agente_solicitudes SET estado = 'retirada', respondida_en = ? WHERE reserva_id = ? AND estado = 'pendiente'").bind(ahora, fila.id),
    env.DB.prepare("INSERT INTO agente_solicitudes (id, reserva_id, codigo, recepcionista, tipo, datos, nota, enviada_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, fila.id, enlace.codigo, quien, solicitud.tipo, JSON.stringify(datos), nota || null, ahora),
  ])
  await empujar(env, {
    titulo: `${enlace.hotel} pide ${solicitud.tipo === "cancelar" ? "cancelar" : "un cambio"}`,
    texto: `${fila.customer_name}, ${fila.people} pax, ${fechaLegible(fila.date)}. ${enPalabras(fila, datos, nota)}`,
    url: "/asistente?hoteles", etiqueta: `solicitud-${fila.id}`,
  })
  // Si el correo falla ahora, el turno de cada 5 minutos lo reintenta.
  await avisarSolicitudes(env, ahora).catch((error) => console.error(JSON.stringify({ evento: "solicitud:sin-aviso", error: String(error) })))
}

const enPalabras = (fila, { fecha, hora, personas }, nota) =>
  [
    fecha && `Fecha: ${fechaLegible(fecha)}.`, hora && `Hora: ${fila.time ?? "sin hora"} a ${hora}.`,
    personas && `Personas: ${fila.people} a ${personas}.`, nota,
  ].filter(Boolean).join(" ")

const PENDIENTES = `SELECT r.*, s.id AS s_id, s.tipo AS s_tipo, s.datos AS s_datos, s.nota AS s_nota, s.recepcionista AS s_quien, s.enviada_en AS s_enviada, h.name AS hotel, t.name AS tour
  FROM agente_solicitudes s JOIN reservations r ON r.id = s.reserva_id JOIN hotels h ON h.id = r.hotel_id LEFT JOIN tours t ON t.id = r.tour_id
  WHERE s.estado = 'pendiente' AND r.status <> 'cancelled'`

export async function avisarSolicitudes(env, ahora) {
  if (!puedeAvisar(env)) return
  const { results } = await env.DB.prepare(`${PENDIENTES} AND s.avisada_en IS NULL ORDER BY s.enviada_en LIMIT 10`).all()
  for (const fila of results) {
    const cancela = fila.s_tipo === "cancelar"
    await enviarCorreo(env, {
      asunto: `${fila.hotel} pide ${cancela ? "cancelar" : "cambiar"}: ${fila.customer_name}, ${fechaLegible(fila.date)}`,
      clave: fila.s_id,
      html: [
        `<p>${escaparHtml(fila.s_quien)} pide ${cancela ? "cancelar" : "cambiar"} la reserva ${escaparHtml(fila.code)} de ${escaparHtml(fila.customer_name)}, ${escaparHtml(fila.tour ?? "sin tour")}, ${fechaLegible(fila.date)}, ${escaparHtml(fila.time ?? "sin hora")}.</p>`,
        `<p>${escaparHtml(enPalabras(fila, JSON.parse(fila.s_datos), fila.s_nota))}</p>`,
        `<p><a href="${escaparHtml(env.PANEL)}?hoteles"><b>Aceptar o rechazar en Epic</b></a></p>`,
        "<p>La reserva sigue igual hasta que aceptes.</p>",
      ].join(""),
    })
    await env.DB.prepare("UPDATE agente_solicitudes SET avisada_en = ? WHERE id = ?").bind(ahora, fila.s_id).run()
  }
}

/** Lo que cambiaría en la reserva, con la misma forma que los cambios del chat para poder deshacerlo. */
function operacion(fila) {
  const { fecha, hora, personas } = JSON.parse(fila.s_datos)
  const despues = fila.s_tipo === "cancelar" ? { status: "cancelled" } : {}
  if (fecha) despues.date = fecha
  if (hora) despues.time = hora
  if (personas) {
    despues.people = personas
    // El depósito se guarda sumado; por persona sigue siendo el mismo.
    if (fila.deposit_cents) despues.deposit_cents = Math.round((fila.deposit_cents / fila.people) * personas)
  }
  if (fila.s_nota) despues.note = [fila.note, `${fila.s_tipo === "cancelar" ? "Cancelación pedida" : "Cambio pedido"} por ${fila.s_quien}: ${fila.s_nota}`].filter(Boolean).join("\n").slice(0, 2000)
  const cambia = Object.keys(despues).filter((columna) => (fila[columna] ?? null) !== despues[columna])
  const lineas = [
    fecha && { campo: "Fecha", antes: fechaLegible(fila.date), despues: fechaLegible(fecha) },
    hora && { campo: "Hora", antes: fila.time ?? "Sin hora", despues: hora },
    personas && { campo: "Personas", antes: String(fila.people), despues: String(personas) },
    fila.s_tipo === "cancelar" && { campo: "Estado", antes: fila.status === "confirmed" ? "Confirmada" : null, despues: "Cancelada" },
    fila.s_nota && { campo: "Mensaje", antes: null, despues: fila.s_nota },
  ].filter(Boolean)
  return {
    tipo: "cambiar", tabla: "reservations", id: fila.id, avisos: [], lineas,
    titulo: `${fila.code}, ${fila.customer_name}`,
    antes: Object.fromEntries(cambia.map((columna) => [columna, fila[columna] ?? null])),
    despues: Object.fromEntries(cambia.map((columna) => [columna, despues[columna]])),
  }
}

/** Para el panel: cada solicitud con el antes y el después, y lo que conviene mirar antes de aceptar. */
export async function verSolicitudes(env, catalogos, ahora) {
  const { results } = await env.DB.prepare(`${PENDIENTES} ORDER BY s.enviada_en`).all()
  if (!results.length) return []
  const [filas, { results: autorizados }] = await Promise.all([
    leerReservas(env, results.map(({ date }) => date).sort()[0]),
    env.DB.prepare("SELECT fecha FROM agente_autorizaciones").all(),
  ])
  return results.map((fila) => {
    const { lineas, despues } = operacion(fila)
    const nueva = { ...fila, ...despues }
    const dias = new Set([fila.date, nueva.date])
    return {
      id: fila.s_id, tipo: fila.s_tipo, hotel: fila.hotel, cliente: fila.customer_name, codigo: fila.code, tour: fila.tour, fecha: fila.date, hora: fila.time,
      quien: fila.s_quien, enviada: fila.s_enviada, lineas,
      avisos: [
        salidaDe(fila) - ahora < DIA_ENTERO && "Falta menos de 24 horas para la salida.",
        autorizados.some(({ fecha }) => dias.has(fecha)) && `La operación de ese día ya se envió. Avísale a ${nombreDe(catalogos, "guia", fila.guide_id) ?? "los guías"}.`,
        ...revisarReserva(catalogos, filas, nueva, ahora),
      ].filter(Boolean),
    }
  })
}

export async function responderSolicitud(env, { id, motivo }, usuario, nombre, ahora) {
  const fila = await env.DB.prepare(`${PENDIENTES} AND s.id = ?`).bind(String(id)).first()
  if (!fila) throw new Aviso("Esa solicitud ya se respondió o el hotel la retiró.")
  const respuesta = typeof motivo === "string" ? motivo.trim().slice(0, 300) : null
  if (respuesta === "") throw new Aviso("Escribe el motivo, para que el hotel sepa qué decirle al huésped.")
  if (respuesta === null) {
    const cambio = operacion(fila)
    if (cambio.despues.date || cambio.despues.time) {
      const salida = salidaDe({ ...fila, ...cambio.despues })
      if (salida <= ahora) throw new Aviso("La fecha que pidió el hotel ya pasó.")
    }
    if (Object.keys(cambio.despues).length) await aprobar(env, { id: (await guardarPropuesta(env, [cambio], usuario, ahora)).id }, usuario, ahora)
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE agente_solicitudes SET estado = ?, respondida_en = ?, por = ?, respuesta = ? WHERE id = ? AND estado = 'pendiente'")
      .bind(respuesta === null ? "aceptada" : "rechazada", ahora, nombre, respuesta, fila.s_id),
    // Quien responde ya vio la reserva.
    env.DB.prepare("UPDATE agente_pedidos SET recibido_en = ?, recibido_por = ? WHERE reserva_id = ? AND recibido_en IS NULL").bind(ahora, nombre, fila.id),
  ])
  await refrescar(env)
}

export const porResponder = async (env) => (await env.DB.prepare(`SELECT count(*) AS n FROM (${PENDIENTES})`).first()).n
