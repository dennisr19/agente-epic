import { simplificar } from "./texto.js"
import { esParque } from "./tours.js"

export const FALTAN_ENTRADAS = "Falta confirmar entradas del parque."

/** La reserva de esa misma persona, para ese tour y ese día, si ya está en Epic. */
export async function repetida(env, datos, tour) {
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

export const cerrar = (env, id, estado, motivo, datos, reserva, ahora) =>
  env.DB.prepare(
    `UPDATE agente_correos SET estado = ?, motivo = ?, datos = ?, reserva_id = ?, procesado_en = ?
     WHERE id = ? AND estado IN ('pendiente', 'revisar')`,
  ).bind(estado, motivo, JSON.stringify(datos), reserva, ahora, id)

/** Una reserva por tour. Todas entran juntas o ninguna. */
export async function crear(env, correo, datos, pedidos, hotel, ahora, solicitudes = []) {
  const ids = pedidos.map((_, i) => `res_agente_${correo.id}${i ? `_${i + 1}` : ""}`)
  const nota = [
    "Reserva creada por el agente desde un correo.",
    datos.telefono && `Teléfono: ${datos.telefono}.`,
    datos.correo && `Correo: ${datos.correo}.`,
    datos.pagado && `Pagó en línea ${datos.pagado}.`,
    datos.notas,
  ]
  // El consecutivo se calcula dentro del INSERT: dos altas a la vez no toman el mismo.
  await env.DB.batch([
    ...pedidos.map(({ tour, fecha, hora, personas }, i) =>
      env.DB.prepare(
        `INSERT INTO reservations (id, organization_id, code, date, time, customer_name, people,
           tour_id, hotel_id, pickup_point, note, payment_pending, status, net_rate_cents)
         SELECT ?1, ?2, 'T' || (coalesce(max(cast(substr(code, 2) AS integer)), 0) + 1),
           ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'confirmed', (SELECT coalesce(max(price_cents), 0) FROM tours WHERE id = ?7)
         FROM reservations WHERE organization_id = ?2 AND code LIKE 'T%'`,
      ).bind(ids[i], env.ORGANIZACION_ID, fecha, hora, datos.cliente, personas, tour.id, hotel?.id ?? null, hotel ? null : datos.hotel, [esParque(tour) && FALTAN_ENTRADAS, ...nota].filter(Boolean).join(" "), datos.pagado ? 0 : 1),
    ),
    ...pedidos.flatMap(({ tour }, i) => (esParque(tour) ? [env.DB.prepare("INSERT OR IGNORE INTO agente_cupos (reserva_id) VALUES (?)").bind(ids[i])] : [])),
    cerrar(env, correo.id, "reservado", null, { ...datos, reservas: ids }, ids[0], ahora),
    ...solicitudes.map((id) => env.DB.prepare("UPDATE agente_correos SET estado = 'reservado', motivo = NULL, reserva_id = ? WHERE id = ? AND estado = 'revisar'").bind(ids[0], id)),
  ])
  return ids
}
