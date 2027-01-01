import { hechosDe } from "../tours.js"
import { Aviso } from "./catalogo.js"
import { esDueno } from "./operacion.js"

const SITIO = "https://epicadventurescr.com"

/** Lo que cobra hoy la página, tour por tour. Si la página no contesta, la lista se ve igual sin ese dato. */
async function preciosDeLaPagina() {
  try {
    const respuesta = await fetch("https://pagos.epicadventurescr.com/api/tours?lang=es", { signal: AbortSignal.timeout(4000) })
    const { tours } = await respuesta.json()
    return Object.fromEntries(tours.map(({ slug, title, price }) => [slug, { nombre: title, cents: Math.round(Number(price.amount.replace(/[^\d.]/g, "")) * 100) }]))
  } catch {
    return null
  }
}

/** La lista de precios: antes, ahora, con el impuesto, y lo que dice la página web. */
export async function verPrecios(env, usuario) {
  const [pagina, { results }] = await Promise.all([
    preciosDeLaPagina(),
    env.DB.prepare(
      `SELECT t.id, t.name, t.price_cents, p.antes_cents, p.cambiado_en FROM tours t
       LEFT JOIN agente_precios p ON p.id = (SELECT max(id) FROM agente_precios WHERE tour_id = t.id AND despues_cents = t.price_cents)
       WHERE t.organization_id = ? AND t.active = 1 AND (t.price_cents > 0 OR p.id IS NOT NULL) ORDER BY t.name`,
    ).bind(env.ORGANIZACION_ID).all(),
  ])
  const precios = results.map(({ id, name, price_cents, antes_cents, cambiado_en }) => {
    const hechos = hechosDe({ name })
    const ruta = hechos?.ruta
    return {
      id, nombre: name, precio: price_cents, antes: antes_cents, cambiado: cambiado_en,
      incluye: hechos?.incluye?.map(({ es }) => es) ?? [],
      web: ruta ? { ...pagina?.[ruta], es: `${SITIO}/es/tours/${ruta}/`, en: `${SITIO}/tours/${ruta}/` } : null,
    }
  })
  return { precios, dueno: esDueno(env, usuario) }
}

/** Cambia un precio por persona, sin impuesto. Las reservas ya hechas guardan el suyo y no se tocan. */
export async function cambiarPrecio(env, { tour, precio, visto }, usuario, ahora) {
  if (!esDueno(env, usuario)) throw new Aviso("Solo el dueño cambia los precios.")
  const escrito = String(precio ?? "").trim().replace(",", ".")
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(escrito) || !Number(escrito)) throw new Aviso("Escribe el precio en dólares, por ejemplo 85.")
  const cents = Math.round(Number(escrito) * 100)
  const fila = await env.DB.prepare("SELECT price_cents FROM tours WHERE id = ? AND organization_id = ?").bind(String(tour), env.ORGANIZACION_ID).first()
  if (!fila) throw new Aviso("No encontré ese tour en Epic.")
  if (fila.price_cents !== visto) throw new Aviso("Alguien cambió este precio hace un momento. Abre la lista otra vez.")
  if (fila.price_cents !== cents)
    await env.DB.batch([
      env.DB.prepare("INSERT INTO agente_precios (tour_id, antes_cents, despues_cents, usuario, cambiado_en) VALUES (?, ?, ?, ?, ?)").bind(String(tour), fila.price_cents, cents, usuario, ahora),
      env.DB.prepare("UPDATE tours SET price_cents = ?, updated_at = ? WHERE id = ? AND organization_id = ?").bind(cents, ahora, String(tour), env.ORGANIZACION_ID),
    ])
  return verPrecios(env, usuario)
}
