const MAXIMO = 600

const MEDIO = `CASE WHEN p.reserva_id IS NOT NULL THEN 'hotel' WHEN r.id LIKE 'res_agente_%' THEN 'web'
  WHEN r.id LIKE 'res_reception_%' THEN 'whatsapp' WHEN r.id LIKE 'res_chat_%' THEN 'chat' ELSE 'epic' END`

/** Las últimas reservas en el orden en que entraron, con quién envió cada una. Sin autor guardado, `quien` va vacío. */
export async function verIngresadas(env) {
  const { results } = await env.DB.prepare(
    `SELECT r.id, r.code AS codigo, r.customer_name AS cliente, r.people AS personas, r.date AS fecha, r.time AS hora, r.created_at AS ingresada,
       r.status = 'cancelled' AS cancelada, t.name AS tour, coalesce(h.name, r.pickup_point) AS hotel, ${MEDIO} AS medio,
       coalesce(p.recepcionista, nullif(trim(u.name), ''), a.usuario) AS quien, p.recibido_en AS recibida, p.recibido_por AS por
     FROM reservations r LEFT JOIN tours t ON t.id = r.tour_id LEFT JOIN hotels h ON h.id = r.hotel_id
     LEFT JOIN agente_pedidos p ON p.reserva_id = r.id LEFT JOIN agente_autores a ON a.reserva_id = r.id LEFT JOIN "user" u ON u.email = a.usuario
     WHERE r.organization_id = ? ORDER BY r.created_at DESC, r.rowid DESC LIMIT ${MAXIMO}`,
  )
    .bind(env.ORGANIZACION_ID)
    .all()
  return { reservas: results, completa: results.length < MAXIMO }
}

/** Quién envió una reserva y a qué hora, para decirlo arriba de su ficha. Se busca por id o por código. */
export const verOrigen = (env, { id, codigo }) =>
  env.DB.prepare(
    `SELECT ${MEDIO} AS medio, coalesce(p.enviado_en, r.created_at) AS cuando, r.customer_name AS cliente, h.name AS hotel, p.empresa,
       coalesce(p.recepcionista, nullif(trim(u.name), ''), a.usuario) AS quien
     FROM reservations r LEFT JOIN agente_pedidos p ON p.reserva_id = r.id LEFT JOIN agente_enlaces e ON e.codigo = p.codigo LEFT JOIN hotels h ON h.id = e.hotel_id
     LEFT JOIN agente_autores a ON a.reserva_id = r.id LEFT JOIN "user" u ON u.email = a.usuario
     WHERE r.organization_id = ?1 AND (r.id = ?2 OR r.code = ?3) LIMIT 1`,
  )
    .bind(env.ORGANIZACION_ID, id ?? "", codigo ?? "")
    .first()

export const anotar = (env, reserva, usuario, ahora) =>
  env.DB.prepare("INSERT OR IGNORE INTO agente_autores (reserva_id, usuario, anotado_en) VALUES (?, ?, ?)").bind(reserva, usuario, ahora)

/** Las que entraron por el formulario de Epic desde ese momento y todavía no tienen autor. */
export async function sinAutor(env, desde) {
  const { results } = await env.DB.prepare(
    `SELECT id FROM reservations WHERE organization_id = ? AND created_at >= ? AND substr(id, 1, 7) NOT IN ('res_hot', 'res_age', 'res_rec', 'res_cha')
       AND id NOT IN (SELECT reserva_id FROM agente_autores)`,
  )
    // Epic guarda la hora de ingreso sin milésimas.
    .bind(env.ORGANIZACION_ID, Math.floor(desde / 1000) * 1000)
    .all()
  return results.map(({ id }) => id)
}
