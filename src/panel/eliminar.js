import { enCostaRica, sumarDias } from "../tiempo.js"
import { Aviso } from "./catalogo.js"
import { leerReservas, nombreDe, sinAsignar } from "./reservas.js"

const DIAS_GUARDADA = 30
const UN_DIA = 86_400_000
/** Lo que el agente anotó de una reserva. Se queda mientras se pueda recuperar. */
const ANOTADO = ["agente_entradas", "agente_compras", "agente_pedidos", "agente_autores", "agente_solicitudes", "agente_recogidas", "agente_cupos"]

/** Pasados los 30 días se borra de verdad, con los pasaportes. */
export async function vaciarEliminadas(env, ahora) {
  const limite = ahora - DIAS_GUARDADA * UN_DIA
  const viejas = "SELECT reserva_id FROM agente_eliminadas WHERE eliminada_en < ?"
  if (!(await env.DB.prepare(`${viejas} LIMIT 1`).bind(limite).first())) return
  await env.DB.batch([
    ...ANOTADO.map((tabla) => env.DB.prepare(`DELETE FROM ${tabla} WHERE reserva_id IN (${viejas})`).bind(limite)),
    env.DB.prepare("DELETE FROM agente_eliminadas WHERE eliminada_en < ?").bind(limite),
  ])
}

const ficha = (catalogos, fila) => ({
  id: fila.id, codigo: fila.code, cliente: fila.customer_name, personas: fila.people, fecha: fila.date, hora: fila.time,
  tour: nombreDe(catalogos, "tour", fila.tour_id), hotel: nombreDe(catalogos, "hotel", fila.hotel_id) ?? fila.pickup_point,
  cancelada: fila.status === "cancelled",
})

/** Lo que conviene saber antes de eliminarla. */
function avisosDe(catalogos, fila, delHotel, hoy) {
  const guia = !sinAsignar(catalogos, "guia", fila.guide_id) && nombreDe(catalogos, "guia", fila.guide_id)
  const viva = fila.status !== "cancelled"
  return [
    viva && fila.date < hoy && "Ya salió. Al eliminarla, también sale de las ventas y de lo que se le debe al guía o al agente.",
    viva && fila.date >= hoy && guia && `Tiene guía asignado, ${guia}. Avísale si ya le enviaste la operación.`,
    delHotel && "La envió el hotel desde su enlace. También desaparece de su lista, sin avisarle.",
  ].filter(Boolean)
}

/** Las que se pueden eliminar, de la más reciente a la más vieja, y las que todavía se pueden recuperar. */
export async function verEliminar(env, catalogos, ahora) {
  await vaciarEliminadas(env, ahora)
  const { fecha: hoy } = enCostaRica(ahora)
  const [filas, pedidos, eliminadas] = await Promise.all([
    leerReservas(env),
    env.DB.prepare("SELECT reserva_id FROM agente_pedidos").all(),
    env.DB.prepare("SELECT * FROM agente_eliminadas ORDER BY eliminada_en DESC").all(),
  ])
  const deHotel = new Set(pedidos.results.map(({ reserva_id }) => reserva_id))
  return {
    reservas: filas.reverse().map((fila) => ({ ...ficha(catalogos, fila), avisos: avisosDe(catalogos, fila, deHotel.has(fila.id), hoy) })),
    eliminadas: eliminadas.results.map(({ fila, usuario, eliminada_en }) => ({
      ...ficha(catalogos, JSON.parse(fila)), usuario, eliminada: eliminada_en, hasta: sumarDias(enCostaRica(eliminada_en).fecha, DIAS_GUARDADA),
    })),
  }
}

/** La saca de Epic y guarda una copia completa, todo o nada. */
export async function eliminarReserva(env, { reserva }, usuario, ahora) {
  const id = String(reserva ?? "")
  const fila = await env.DB.prepare("SELECT * FROM reservations WHERE id = ? AND organization_id = ?").bind(id, env.ORGANIZACION_ID).first()
  if (!fila) throw new Aviso("Esa reserva ya no está en Epic.")
  const de = (tabla) => env.DB.prepare(`SELECT * FROM ${tabla} WHERE reservation_id = ?`).bind(id).all()
  const [pasajeros, comidas] = await Promise.all([de("reservation_tickets"), de("reservation_meals")])
  // Si alguien la cambió después de leerla, la copia no se guarda y tampoco se borra nada.
  const copiada = "EXISTS (SELECT 1 FROM agente_eliminadas WHERE reserva_id = ?1)"
  const pasos = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO agente_eliminadas (reserva_id, codigo, fila, pasajeros, comidas, usuario, eliminada_en)
       SELECT id, code, ?2, ?3, ?4, ?5, ?6 FROM reservations WHERE id = ?1 AND updated_at IS ?7`,
    ).bind(id, JSON.stringify(fila), JSON.stringify(pasajeros.results), JSON.stringify(comidas.results), usuario, ahora, fila.updated_at),
    env.DB.prepare(`DELETE FROM reservation_tickets WHERE reservation_id = ?1 AND ${copiada}`).bind(id),
    env.DB.prepare(`DELETE FROM reservation_meals WHERE reservation_id = ?1 AND ${copiada}`).bind(id),
    env.DB.prepare(`DELETE FROM reservations WHERE id = ?1 AND ${copiada}`).bind(id),
  ])
  if (!pasos[0].meta.changes) throw new Aviso("Alguien cambió esa reserva mientras tanto. Revísala y elimínala otra vez.")
  return { texto: `${fila.code} eliminada. Se puede recuperar hasta el ${sumarDias(enCostaRica(ahora).fecha, DIAS_GUARDADA).split("-").reverse().join("/")}.` }
}

function volver(env, tabla, fila) {
  const columnas = Object.keys(fila)
  if (columnas.some((columna) => !/^[a-z_]+$/.test(columna))) throw new Error(`Columna no permitida en ${tabla}`)
  return env.DB.prepare(`INSERT INTO ${tabla} (${columnas.join(", ")}) VALUES (${columnas.map(() => "?").join(", ")})`).bind(...Object.values(fila))
}

/** Vuelve igual que estaba. Si su código ya lo tiene otra reserva, toma el siguiente. */
export async function recuperarReserva(env, { reserva }, ahora) {
  const copia = await env.DB.prepare("SELECT * FROM agente_eliminadas WHERE reserva_id = ?").bind(String(reserva ?? "")).first()
  if (!copia) throw new Aviso("Esa reserva ya no se puede recuperar.")
  const { ocupado, siguiente } = await env.DB.prepare(
    `SELECT coalesce(sum(code = ?1), 0) AS ocupado, 'T' || (coalesce(max(cast(substr(code, 2) AS integer)), 0) + 1) AS siguiente
     FROM reservations WHERE organization_id = ?2 AND code LIKE 'T%'`,
  ).bind(copia.codigo, env.ORGANIZACION_ID).first()
  const code = ocupado ? siguiente : copia.codigo
  await env.DB.batch([
    volver(env, "reservations", { ...JSON.parse(copia.fila), code, updated_at: ahora }),
    ...JSON.parse(copia.pasajeros).map((fila) => volver(env, "reservation_tickets", fila)),
    ...JSON.parse(copia.comidas).map((fila) => volver(env, "reservation_meals", fila)),
    env.DB.prepare("DELETE FROM agente_eliminadas WHERE reserva_id = ?").bind(copia.reserva_id),
  ])
  return { texto: ocupado ? `Recuperada con el código ${code}, porque ${copia.codigo} ya lo tiene otra reserva.` : `${code} está otra vez en Epic.` }
}
