import { timbrar } from "./empuje.js"
import { Aviso } from "./panel/catalogo.js"
import { enCostaRica, fechaLegible, momentoSalida } from "./tiempo.js"

const MINUTO = 60_000
/** El primer aviso sale al enviar. Sin respuesta, el segundo sale a los 10 minutos y el tercero 20 después. */
const ESPERAS = { 0: 0, 1: 10 * MINUTO, 2: 20 * MINUTO }
const PAUSA_DEL_HOTEL = 5 * MINUTO
const TOPE = 8
const DE_NOCHE = ({ hora }) => hora >= "21:00" || hora < "06:00"

/** Solo lo que ese enlace puede ver: lo de su hotel o, en el enlace general, lo que envió ese aparato. Va con `suyo(enlace)`. */
export const SUYO = "(r.hotel_id = ? OR EXISTS (SELECT 1 FROM agente_pedidos q WHERE q.reserva_id = r.id AND q.codigo = ? AND q.aparato = ?))"
export const suyo = ({ hotel_id, codigo, aparato }) => [hotel_id, codigo, aparato ?? null]

/** Lo que mandaron los hoteles y nadie en Epic ha respondido: reservas, cambios y mensajes. */
const ESPERAN = `SELECT x.*, r.customer_name, r.people, r.date, r.time, coalesce(p.empresa, h.name, x.recepcionista) AS hotel FROM (
    SELECT 'agente_pedidos' AS tabla, reserva_id AS clave, reserva_id, codigo, recepcionista, enviado_en AS enviada, sono_en, avisos
      FROM agente_pedidos WHERE recibido_en IS NULL AND propuesta IS NULL
    UNION ALL
    SELECT 'agente_solicitudes', id, reserva_id, codigo, recepcionista, enviada_en, sono_en, avisos FROM agente_solicitudes WHERE estado = 'pendiente'
  ) x JOIN reservations r ON r.id = x.reserva_id LEFT JOIN hotels h ON h.id = r.hotel_id LEFT JOIN agente_pedidos p ON p.reserva_id = r.id
  WHERE r.status <> 'cancelled'`

/** Queda en la nota mientras Epic no acepte la hora, para que se vea en cualquier pantalla de Epic. */
export const HORA_CONSULTADA = "Hora por confirmar: el hotel la consultó."

export const marcarRecibido = (env, reserva, nombre, respuesta, ahora) =>
  env.DB.batch([
    env.DB.prepare("UPDATE agente_pedidos SET recibido_en = coalesce(recibido_en, ?), recibido_por = ?, respuesta = ? WHERE reserva_id = ?").bind(ahora, nombre, respuesta, reserva),
    env.DB.prepare("UPDATE reservations SET note = trim(replace(note, ?, '')) WHERE id = ? AND organization_id = ?").bind(HORA_CONSULTADA, reserva, env.ORGANIZACION_ID),
  ])

/** Anota que se avisó, para que el hotel lo vea en su enlace. */
export const anotarAviso = (env, tabla, clave, ahora) =>
  env.DB.prepare(`UPDATE ${tabla === "agente_pedidos" ? "agente_pedidos" : "agente_solicitudes"} SET sono_en = ?, avisos = avisos + 1 WHERE ${tabla === "agente_pedidos" ? "reserva_id" : "id"} = ?`)
    .bind(ahora, clave)
    .run()

const lleva = (ms) => {
  const minutos = Math.max(1, Math.round(ms / MINUTO))
  return minutos < 60 ? `${minutos} min` : `${Math.floor(minutos / 60)} h`
}

async function recordarle(env, filas, ahora, titulo) {
  const [una] = filas
  await timbrar(env, {
    titulo: titulo ?? (filas.length > 1 ? `${filas.length} envíos de hoteles sin responder` : `${una.hotel} espera tu respuesta`),
    texto: filas.length > 1
      ? filas.map(({ hotel, customer_name }) => `${hotel}: ${customer_name}`).join(". ")
      : `${una.customer_name}, ${una.people} pax, ${fechaLegible(una.date)}${una.time ? `, ${una.time}` : ""}. ${una.recepcionista} espera hace ${lleva(ahora - una.enviada)}.`,
    url: `/asistente?hoteles=${filas.length > 1 ? "" : una.reserva_id}`,
    // Con otra etiqueta vuelve a sonar aunque el aviso anterior siga en la pantalla.
    etiqueta: `espera-${una.clave}-${una.avisos}`,
  })
  for (const { tabla, clave } of filas) await anotarAviso(env, tabla, clave, ahora)
}

/** Vuelve a sonar por lo que nadie ha respondido. De noche espera a las 6 a. m., salvo que la salida sea en menos de 12 horas. */
export async function insistir(env, ahora) {
  const { results } = await env.DB.prepare(`${ESPERAN} AND x.avisos < 3 AND x.enviada > ? ORDER BY x.enviada LIMIT 20`).bind(ahora - 24 * 60 * MINUTO).all()
  const noche = DE_NOCHE(enCostaRica(ahora))
  const tocan = results.filter((fila) => {
    const falta = momentoSalida(fila.date, fila.time ?? "23:59") - ahora
    return ahora - (fila.sono_en ?? fila.enviada) >= ESPERAS[fila.avisos] && (!noche || Math.abs(falta) < 12 * 60 * MINUTO)
  })
  if (tocan.length) await recordarle(env, tocan, ahora)
}

/** "Avisar otra vez" desde el enlace del hotel. Con una pausa y un tope, para que no se vuelva ruido. */
export async function avisarOtraVez(env, enlace, reserva, ahora) {
  const { results } = await env.DB.prepare(`${ESPERAN} AND r.id = ? AND ${SUYO} AND r.organization_id = ? ORDER BY x.enviada DESC LIMIT 1`)
    .bind(String(reserva), ...suyo(enlace), env.ORGANIZACION_ID)
    .all()
  const [fila] = results
  if (!fila) throw new Aviso("Epic ya respondió. Actualiza la página para verlo.")
  if (ahora - (fila.sono_en ?? 0) < PAUSA_DEL_HOTEL) throw new Aviso("Epic acaba de recibir el aviso. Espera 5 minutos para enviarle otro.")
  if (fila.avisos >= TOPE) throw new Aviso("Ya se le avisó varias veces. Llama a Epic por teléfono.")
  await recordarle(env, [fila], ahora, `${fila.hotel} te avisa otra vez`)
}
