import { simplificar } from "../texto.js"
import { fechaLegible } from "../tiempo.js"
import { Aviso, parecidos } from "./catalogo.js"
import { dolares, normalizarHora } from "./valores.js"

const CATALOGO_DE = { tour: "tour_id", hotel: "hotel_id", guia: "guide_id", chofer: "driver_id", agente: "agent_id" }

/** "Pendiente" se usa en Epic como si fuera un guía o un chofer: cuenta como sin asignar. */
export const sinAsignar = (catalogos, tipo, id) => {
  const fila = id && catalogos[tipo].find((candidata) => candidata.id === id)
  return !fila || simplificar(fila.name) === "pendiente"
}

export const nombreDe = (catalogos, tipo, id) => catalogos[tipo].find((fila) => fila.id === id)?.name ?? null

export async function leerReservas(env, desde = "0000-01-01", hasta = "9999-12-31") {
  const { results } = await env.DB.prepare(
    `SELECT * FROM reservations WHERE organization_id = ? AND date BETWEEN ? AND ? ORDER BY date, time, code`,
  )
    .bind(env.ORGANIZACION_ID, desde, hasta)
    .all()
  return results
}

const lleno = (valor) => typeof valor === "string" && valor.trim() !== "" && !/^null$/i.test(valor.trim())

/** Solo cuentan los filtros con un valor: un modelo a veces manda cadenas vacías. */
export function filtroUtil(filtro = {}) {
  const util = {}
  for (const [clave, valor] of Object.entries(filtro ?? {})) {
    if (Array.isArray(valor) ? valor.length : valor === true || lleno(valor)) util[clave] = valor
  }
  return util
}

export async function buscarReservas(env, catalogos, filtroCrudo) {
  const filtro = filtroUtil(filtroCrudo)
  const esFecha = (valor) => /^\d{4}-\d{2}-\d{2}$/.test(valor ?? "")
  let filas = await leerReservas(
    env,
    esFecha(filtro.desde) ? filtro.desde : undefined,
    esFecha(filtro.hasta) ? filtro.hasta : undefined,
  )
  if (filtro.codigos) {
    const codigos = new Set(filtro.codigos.map((codigo) => String(codigo).trim().toUpperCase().replace(/^(?=\d)/, "T")))
    filas = filas.filter(({ code }) => codigos.has(code.toUpperCase()))
  } else if (filtro.estado && filtro.estado !== "todas") {
    filas = filas.filter(({ status }) => status === filtro.estado)
  } else if (!filtro.estado) {
    filas = filas.filter(({ status }) => status !== "cancelled")
  }
  if (filtro.cliente) {
    const palabras = simplificar(filtro.cliente).split(" ")
    filas = filas.filter(({ customer_name }) => {
      const nombre = ` ${simplificar(customer_name)} `
      return palabras.every((palabra) => nombre.includes(` ${palabra}`))
    })
  }
  if (filtro.hora) {
    const hora = normalizarHora(filtro.hora)
    if (!hora) throw new Aviso(`No entendí la hora "${filtro.hora}".`)
    filas = filas.filter(({ time }) => time === hora)
  }
  for (const [tipo, columna] of Object.entries(CATALOGO_DE)) {
    if (!filtro[tipo]) continue
    const hallados = parecidos(catalogos[tipo], filtro[tipo])
    if (!hallados.length) throw new Aviso(`No encontré "${filtro[tipo]}" en Epic.`)
    const ids = new Set(hallados.map(({ id }) => id))
    filas = filas.filter((fila) => ids.has(fila[columna]))
  }
  if (filtro.sin_guia) filas = filas.filter(({ guide_id }) => sinAsignar(catalogos, "guia", guide_id))
  if (filtro.sin_chofer) filas = filas.filter(({ driver_id }) => sinAsignar(catalogos, "chofer", driver_id))
  if (filtro.por_cobrar) filas = filas.filter(({ payment_pending }) => payment_pending)
  return filas
}

export const total = (fila) => (fila.people * fila.net_rate_cents) / 100

export function tablaReservas(catalogos, filas) {
  return {
    columnas: ["Código", "Fecha", "Hora", "Cliente", "Pax", "Tour", "Guía", "Chofer", "Total"],
    filas: filas.map((fila) => [
      fila.code,
      fechaLegible(fila.date),
      fila.time ?? "",
      fila.customer_name,
      String(fila.people),
      nombreDe(catalogos, "tour", fila.tour_id) ?? "Sin tour",
      nombreDe(catalogos, "guia", fila.guide_id) ?? "Sin guía",
      nombreDe(catalogos, "chofer", fila.driver_id) ?? "Sin chofer",
      dolares(total(fila)),
    ]),
  }
}
