import { simplificar } from "../texto.js"
import { enCostaRica, momentoSalida } from "../tiempo.js"
import { Aviso, CATALOGOS, resolver } from "./catalogo.js"
import { anotar } from "./ingresadas.js"
import { describirRegla, leerReglas } from "./cuentas.js"
import { buscarReservas, filtroUtil, leerReservas, nombreDe, sinAsignar } from "./reservas.js"
import { convertir, dolares, mostrar, NOMBRES, RESERVA } from "./valores.js"

const MAXIMO = 100
const VIGENCIA = 60 * 60 * 1000
/** Entre dos salidas distintas del mismo guía tiene que haber este tiempo. */
export const MINUTOS_ENTRE_SALIDAS = 180

const COLUMNAS = {
  reservations: [...Object.values(RESERVA).map(({ col }) => col), "guide_paid_at", "agent_commission_paid_at", "code"],
  agente_pagos: ["tipo", "persona_id", "tour_id", "modo", "valor"],
  ...Object.fromEntries(
    Object.values(CATALOGOS).map(({ tabla, campos }) => [tabla, Object.values(campos).map(({ col }) => col)]),
  ),
}

export const enMinutos = (hora) => Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5))

/** Otra salida del guía el mismo día, demasiado cerca para llegar. */
export function chocaCon(filas, { id, date, time, tour_id }, guia) {
  return filas.find(
    (otra) =>
      otra.id !== id &&
      otra.guide_id === guia &&
      otra.date === date &&
      otra.status !== "cancelled" &&
      otra.time &&
      time &&
      !(otra.time === time && otra.tour_id === tour_id) &&
      Math.abs(enMinutos(otra.time) - enMinutos(time)) < MINUTOS_ENTRE_SALIDAS,
  )
}

const camposUtiles = (campos = []) =>
  (Array.isArray(campos) ? campos : []).filter((campo) => campo && typeof campo.campo === "string")

function leerCampos(catalogos, definiciones, campos, actual = {}) {
  const despues = {}
  for (const { campo, valor } of camposUtiles(campos)) {
    if (campo === "nota_agregar" && definiciones.nota) {
      const texto = convertir(catalogos, "nota", definiciones.nota, valor)
      if (texto) despues.note = [actual.note, texto].filter(Boolean).join("\n").slice(0, 2000)
      continue
    }
    const definicion = definiciones[campo]
    if (!definicion) throw new Aviso(`No puedo cambiar "${campo}" aquí.`)
    despues[definicion.col] = convertir(catalogos, campo, definicion, valor, actual[definicion.col])
  }
  return despues
}

const lineas = (catalogos, definiciones, antes, despues) =>
  Object.entries(definiciones).flatMap(([campo, definicion]) =>
    definicion.col in despues
      ? [{
          campo: NOMBRES[campo],
          antes: antes ? mostrar(catalogos, definicion, antes[definicion.col]) : null,
          despues: mostrar(catalogos, definicion, despues[definicion.col]),
        }]
      : [],
  )

const tituloReserva = (catalogos, fila) =>
  `${fila.code}, ${fila.customer_name}, ${nombreDe(catalogos, "tour", fila.tour_id) ?? "sin tour"}, ${fila.date.split("-").reverse().join("/")}`

export function revisarReserva(catalogos, filas, fila, ahora) {
  const avisos = []
  const salida = fila.time ? momentoSalida(fila.date, fila.time) : null
  if (salida && salida <= ahora) avisos.push("Esta salida ya pasó.")
  if (fila.status !== "cancelled" && !sinAsignar(catalogos, "guia", fila.guide_id)) {
    const choque = chocaCon(filas, fila, fila.guide_id)
    if (choque) avisos.push(`${nombreDe(catalogos, "guia", fila.guide_id)} ya tiene otra salida ese día a las ${choque.time} (${choque.code}).`)
  }
  return avisos
}

/** Solo lo que de verdad cambia: así el "antes" sirve para comprobar y para deshacer. */
function diferencia(actual, despues) {
  const cambia = Object.entries(despues).filter(([columna, valor]) => (actual[columna] ?? null) !== valor)
  return {
    antes: Object.fromEntries(cambia.map(([columna]) => [columna, actual[columna] ?? null])),
    despues: Object.fromEntries(cambia),
  }
}

/** La tarifa que se repite en ese hotel y tour, si es clara. */
export function tarifaHabitual(filas, hotel, tour, hoy) {
  const recientes = filas
    .filter((fila) => fila.hotel_id === hotel && fila.tour_id === tour && fila.status !== "cancelled" && fila.net_rate_cents > 0 && fila.date <= hoy)
    .slice(-10)
  const veces = new Map()
  for (const { net_rate_cents } of recientes) veces.set(net_rate_cents, (veces.get(net_rate_cents) ?? 0) + 1)
  const [tarifa, cantidad] = [...veces].sort((a, b) => b[1] - a[1])[0] ?? []
  return cantidad >= 3 && cantidad / recientes.length >= 0.8 ? tarifa : null
}

const hacer = {
  async crear_reserva(env, catalogos, { campos }, ahora) {
    const despues = leerCampos(catalogos, RESERVA, campos)
    const faltan = Object.entries(RESERVA).flatMap(([campo, { col, obligatorio }]) =>
      obligatorio && !despues[col] ? [NOMBRES[campo].toLowerCase()] : [],
    )
    if (faltan.length) throw Object.assign(new Aviso(`Para crear la reserva me falta: ${faltan.join(", ")}.`), { faltan })
    const filas = await leerReservas(env)
    const avisos = []
    if (!despues.net_rate_cents) {
      const tarifa = tarifaHabitual(filas, despues.hotel_id ?? null, despues.tour_id, enCostaRica(ahora).fecha)
      if (tarifa) {
        despues.net_rate_cents = tarifa
        avisos.push(`Usé la tarifa habitual de ese hotel y tour, ${dolares(tarifa / 100)} por persona.`)
      } else avisos.push("Queda sin tarifa: no hay una habitual para ese hotel y tour.")
    }
    const completa = {
      hotel_id: null, pickup_point: null, driver_id: null, guide_id: null, agent_id: null, note: null,
      net_rate_cents: 0, deposit_cents: 0, payment_pending: 1, status: "confirmed", ...despues,
    }
    const igual = filas.find(
      (fila) => fila.date === completa.date && fila.status !== "cancelled" && simplificar(fila.customer_name) === simplificar(completa.customer_name),
    )
    if (igual) avisos.unshift(`Ya hay una reserva de ${igual.customer_name} ese día (${igual.code}).`)
    return [{
      tipo: "crear", tabla: "reservations", id: `res_chat_${crypto.randomUUID()}`, antes: null, despues: completa,
      titulo: `Nueva reserva de ${completa.customer_name}`,
      lineas: lineas(catalogos, RESERVA, null, completa).filter(({ despues: valor }) => valor !== "Sin definir"),
      avisos: [...avisos, ...revisarReserva(catalogos, filas, { ...completa, id: "" }, ahora)],
    }]
  },

  async cambiar_reservas(env, catalogos, { filtro, campos }, ahora) {
    const util = filtroUtil(filtro)
    if (!Object.keys(util).length) throw new Aviso("¿Qué reserva quieres cambiar? Dime el código, el cliente o la fecha.")
    if (!camposUtiles(campos).length) throw new Aviso("¿Qué quieres cambiar de esa reserva?")
    // Un cambio con una sola fecha es de ese día, nunca de ahí en adelante.
    if (util.desde) util.hasta ??= util.desde
    let filas = await buscarReservas(env, catalogos, util)
    const { fecha: hoy } = enCostaRica(ahora)
    // Por nombre y sin fecha, se habla de la próxima salida y no de una vieja.
    if (!util.codigos && !util.desde && !util.hasta && filas.some(({ date }) => date >= hoy))
      filas = filas.filter(({ date }) => date >= hoy)
    if (!filas.length) throw new Aviso("No encontré ninguna reserva así.")
    if (filas.length > MAXIMO) throw new Aviso(`Son ${filas.length} reservas, demasiadas para un solo cambio. Dame un filtro más preciso.`)
    // Varias reservas con el mismo nombre: la persona elige cuáles, ninguna queda marcada de entrada.
    const elegir = filas.length > 1 && Boolean(util.cliente) && !util.codigos && !util.desde
    const todas = await leerReservas(env, filas[0].date < hoy ? filas[0].date : hoy)
    const operaciones = filas.flatMap((fila) => {
      const { antes, despues } = diferencia(fila, leerCampos(catalogos, RESERVA, campos, fila))
      if (!Object.keys(despues).length) return []
      return [{
        tipo: "cambiar", tabla: "reservations", id: fila.id, antes, despues, elegir,
        titulo: tituloReserva(catalogos, fila),
        lineas: lineas(catalogos, RESERVA, fila, despues),
        avisos: revisarReserva(catalogos, todas, { ...fila, ...despues }, ahora),
      }]
    })
    if (!operaciones.length) throw new Aviso("Esa reserva ya está así, no hay nada que cambiar.")
    return operaciones
  },

  async crear_registro(_env, catalogos, { catalogo, nombre, campos }) {
    const definicion = CATALOGOS[catalogo]
    if (!definicion) throw new Aviso("¿Qué quieres agregar: un guía, un chofer, un tour, un hotel o un agente?")
    const base = camposUtiles(campos).filter(({ campo }) => campo !== "nombre")
    const escrito = camposUtiles(campos).find(({ campo }) => campo === "nombre")?.valor ?? nombre
    const despues = { active: 1, ...leerCampos(catalogos, definicion.campos, [{ campo: "nombre", valor: escrito }, ...base]) }
    const igual = catalogos[catalogo].find(({ name }) => simplificar(name) === simplificar(despues.name))
    if (igual) throw new Aviso(`Ya existe ${igual.name} en Epic${igual.active ? "" : ", aunque está inactivo"}.`)
    return [{
      tipo: "crear", tabla: definicion.tabla, id: `${definicion.prefijo}_${crypto.randomUUID()}`, antes: null, despues,
      titulo: `Agregar ${definicion.nombre}: ${despues.name}`,
      lineas: lineas(catalogos, definicion.campos, null, despues), avisos: [],
    }]
  },

  async cambiar_registro(_env, catalogos, { catalogo, nombre, campos }) {
    const definicion = CATALOGOS[catalogo]
    if (!definicion) throw new Aviso("¿Es un guía, un chofer, un tour, un hotel o un agente?")
    if (!nombre?.trim()) throw new Aviso(`¿Qué ${definicion.nombre} quieres cambiar?`)
    const fila = resolver(catalogos, catalogo, nombre, { inactivos: true })
    const { antes, despues } = diferencia(fila, leerCampos(catalogos, definicion.campos, campos, fila))
    if (!Object.keys(despues).length) throw new Aviso(`${fila.name} ya está así, no hay nada que cambiar.`)
    if (despues.name && catalogos[catalogo].some((otra) => otra.id !== fila.id && simplificar(otra.name) === simplificar(despues.name)))
      throw new Aviso(`Ya existe otro registro llamado ${despues.name}.`)
    return [{
      tipo: "cambiar", tabla: definicion.tabla, id: fila.id, antes, despues,
      titulo: `${definicion.nombre[0].toUpperCase()}${definicion.nombre.slice(1)}: ${fila.name}`,
      lineas: lineas(catalogos, definicion.campos, fila, despues), avisos: [],
    }]
  },

  /** Solo anota en Epic que ya se pagó: el agente nunca mueve dinero. */
  async marcar_pago(env, catalogos, { catalogo, nombre, filtro, campos }, ahora) {
    if (catalogo !== "guia" && catalogo !== "agente") throw new Aviso("¿El pago es a un guía o la comisión de un agente?")
    const persona = resolver(catalogos, catalogo, nombre ?? "", { inactivos: true })
    const columna = catalogo === "guia" ? "guide_paid_at" : "agent_commission_paid_at"
    const pagado = !camposUtiles(campos).some(({ campo, valor }) => campo === "pagado" && /^(no|false|0)$/i.test(String(valor)))
    const util = filtroUtil(filtro)
    const { fecha: hoy } = enCostaRica(ahora)
    const filas = (await buscarReservas(env, catalogos, { codigos: util.codigos, desde: util.desde, hasta: util.hasta ?? (util.codigos ? undefined : hoy) }))
      .filter((fila) => fila[catalogo === "guia" ? "guide_id" : "agent_id"] === persona.id && fila.status !== "cancelled")
      .filter((fila) => (fila[columna] === null) === pagado)
    if (!filas.length) throw new Aviso(`${persona.name} no tiene reservas por marcar en ese período.`)
    if (filas.length > MAXIMO) throw new Aviso(`Son ${filas.length} reservas. Dime un período más corto.`)
    return filas.map((fila) => ({
      tipo: "cambiar", tabla: "reservations", id: fila.id,
      antes: { [columna]: fila[columna] }, despues: { [columna]: pagado ? ahora : null },
      titulo: tituloReserva(catalogos, fila),
      lineas: [{
        campo: catalogo === "guia" ? `Pago a ${persona.name}` : `Comisión de ${persona.name}`,
        antes: pagado ? "Pendiente" : "Pagado", despues: pagado ? "Pagado" : "Pendiente",
      }],
      avisos: [],
    }))
  },

  async regla_pago(env, catalogos, { catalogo, nombre, campos }, ahora) {
    if (catalogo !== "guia" && catalogo !== "agente") throw new Aviso("¿Ese pago es para un guía o para un agente?")
    const valorDe = (buscado) => camposUtiles(campos).find(({ campo }) => campo === buscado)?.valor
    const modo = valorDe("modo")
    if (!["salida", "persona", "porcentaje"].includes(modo)) throw new Aviso("¿Se paga por salida, por persona o un porcentaje?")
    const escrito = String(valorDe("valor") ?? "")
    if (/₡|colon|crc/i.test(escrito)) throw new Aviso("Llevo las cuentas en dólares. Dime ese pago en dólares.")
    const valor = Number(escrito.replace(/usd|d[oó]lares|[$%\s]/gi, ""))
    if (!escrito.trim() || !Number.isFinite(valor) || valor < 0 || valor > (modo === "porcentaje" ? 100 : 10_000))
      throw new Aviso("¿Cuánto se paga?")
    const todos = !nombre?.trim() || /^(todos|todas|cada un[oa]|los guias|los agentes|guias|agentes)$/.test(simplificar(nombre))
    const persona = todos ? null : resolver(catalogos, catalogo, nombre)
    const tourEscrito = valorDe("tour")
    const tour = tourEscrito && !/^\s*(null|todos?)?\s*$/i.test(tourEscrito) ? resolver(catalogos, "tour", tourEscrito) : null
    const actual = (await leerReglas(env)).find(
      (regla) => regla.tipo === catalogo && regla.persona_id === (persona?.id ?? null) && regla.tour_id === (tour?.id ?? null),
    )
    const nueva = { modo, valor }
    const quien = persona?.name ?? (catalogo === "guia" ? "todos los guías" : "todos los agentes")
    const comun = {
      tabla: "agente_pagos",
      titulo: `Pago a ${quien}${tour ? ` en ${tour.name}` : ""}`,
      lineas: [{ campo: "Cuánto gana", antes: actual ? describirRegla(actual) : "Sin definir", despues: describirRegla(nueva) }],
      avisos: persona ? [] : ["Vale para quien no tenga un pago propio."],
    }
    if (!actual)
      return [{
        ...comun, tipo: "crear", id: `pago_${crypto.randomUUID()}`, antes: null,
        despues: { tipo: catalogo, persona_id: persona?.id ?? null, tour_id: tour?.id ?? null, ...nueva },
      }]
    const { antes, despues } = diferencia(actual, nueva)
    if (!Object.keys(despues).length) throw new Aviso(`Ya está anotado: ${describirRegla(actual)}.`)
    return [{ ...comun, tipo: "cambiar", id: actual.id, antes, despues }]
  },
}

export async function proponer(env, catalogos, cambios, usuario, ahora) {
  const operaciones = []
  for (const cambio of cambios.slice(0, 20)) {
    const accion = hacer[cambio?.accion]
    if (!accion) throw new Aviso("No entendí qué quieres cambiar.")
    operaciones.push(...(await accion(env, catalogos, cambio, ahora)))
  }
  if (!operaciones.length) throw new Aviso("No entendí qué quieres cambiar.")
  if (operaciones.length > MAXIMO) throw new Aviso("Son demasiados cambios juntos. Hagámoslo por partes.")
  const claves = operaciones.map(({ tabla, id }) => `${tabla}:${id}`)
  if (new Set(claves).size !== claves.length) throw new Aviso("Pediste dos cambios distintos para el mismo registro. Dímelos en una sola frase.")
  return guardarPropuesta(env, operaciones, usuario, ahora)
}

export async function guardarPropuesta(env, operaciones, usuario, ahora) {
  const id = crypto.randomUUID()
  const resumen =
    operaciones.length === 1 ? operaciones[0].titulo : `${operaciones.length} registros: ${operaciones[0].titulo} y otros`
  await env.DB.prepare(
    "INSERT INTO agente_cambios (id, organization_id, usuario, resumen, detalle, creado_en) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, env.ORGANIZACION_ID, usuario, resumen, JSON.stringify(operaciones), ahora)
    .run()
  return { id, operaciones: operaciones.map(({ titulo, lineas: detalle, avisos, elegir }) => ({ titulo, lineas: detalle, avisos, elegir })) }
}

const permitida = (tabla, columna) => {
  if (!COLUMNAS[tabla]?.includes(columna)) throw new Error(`Columna no permitida: ${tabla}.${columna}`)
  return columna
}

/** Que nadie haya tocado esos registros desde que se propuso el cambio. Una consulta por tabla. */
async function comprobar(env, operaciones) {
  const cambios = operaciones.filter(({ tipo }) => tipo === "cambiar")
  for (const tabla of new Set(cambios.map((cambio) => cambio.tabla))) {
    const suyos = cambios.filter((cambio) => cambio.tabla === tabla)
    const columnas = [...new Set(suyos.flatMap(({ antes }) => Object.keys(antes)))].map((columna) => permitida(tabla, columna))
    const { results } = await env.DB.prepare(
      `SELECT ${["id", ...columnas].join(", ")} FROM ${tabla} WHERE organization_id = ? AND id IN (SELECT value FROM json_each(?))`,
    )
      .bind(env.ORGANIZACION_ID, JSON.stringify(suyos.map(({ id }) => id)))
      .all()
    for (const { id, antes, titulo } of suyos) {
      const fila = results.find((una) => una.id === id)
      if (!fila || Object.keys(antes).some((columna) => (fila[columna] ?? null) !== antes[columna]))
        throw new Aviso(`Alguien cambió "${titulo}" mientras tanto. Pídemelo otra vez para ver los datos nuevos.`)
    }
  }
}

function escribir(env, { tipo, tabla, id, despues, antes }, ahora) {
  const columnas = Object.keys(despues).map((columna) => permitida(tabla, columna))
  const valores = Object.values(despues)
  if (tipo === "cambiar") {
    const previas = Object.keys(antes).map((columna) => `${permitida(tabla, columna)} IS ?`)
    return env.DB.prepare(
      `UPDATE ${tabla} SET ${columnas.map((columna) => `${columna} = ?`).join(", ")}, updated_at = ?
       WHERE id = ? AND organization_id = ? AND ${previas.join(" AND ")}`,
    ).bind(...valores, ahora, id, env.ORGANIZACION_ID, ...Object.values(antes))
  }
  const marcas = columnas.map(() => "?").join(", ")
  if (tabla !== "reservations")
    return env.DB.prepare(
      `INSERT INTO ${tabla} (id, organization_id, updated_at, ${columnas.join(", ")}) VALUES (?, ?, ?, ${marcas})`,
    ).bind(id, env.ORGANIZACION_ID, ahora, ...valores)
  // El consecutivo se calcula dentro del INSERT: dos altas a la vez no toman el mismo.
  return env.DB.prepare(
    `INSERT INTO reservations (id, organization_id, updated_at, ${columnas.join(", ")}, code)
     SELECT ?, ?, ?, ${marcas}, 'T' || (coalesce(max(cast(substr(code, 2) AS integer)), 0) + 1)
     FROM reservations WHERE organization_id = ? AND code LIKE 'T%'`,
  ).bind(id, env.ORGANIZACION_ID, ahora, ...valores, env.ORGANIZACION_ID)
}

const leerCambio = (env, id) =>
  env.DB.prepare("SELECT * FROM agente_cambios WHERE id = ? AND organization_id = ?").bind(id, env.ORGANIZACION_ID).first()

/** Guarda lo aprobado, todo o nada, y deja el "antes" para poder deshacerlo. */
export async function aprobar(env, { id, incluidos }, usuario, ahora) {
  const cambio = await leerCambio(env, String(id))
  if (!cambio || cambio.usuario !== usuario) throw new Aviso("No encontré ese cambio.")
  if (cambio.estado !== "propuesto") throw new Aviso("Ese cambio ya se guardó.")
  if (ahora - cambio.creado_en > VIGENCIA) throw new Aviso("Pasó más de una hora. Pídemelo otra vez para ver los datos al día.")
  const todas = JSON.parse(cambio.detalle)
  const operaciones = Array.isArray(incluidos) ? todas.filter((_, indice) => incluidos.includes(indice)) : todas
  if (!operaciones.length) throw new Aviso("No elegiste ningún cambio.")
  await comprobar(env, operaciones)
  const nuevas = operaciones.filter(({ tipo, tabla }) => tipo === "crear" && tabla === "reservations")
  const resumen =
    operaciones.length === 1 ? operaciones[0].titulo : `${operaciones.length} registros: ${operaciones[0].titulo} y otros`
  await env.DB.batch([
    env.DB.prepare("UPDATE agente_cambios SET estado = 'guardado', guardado_en = ?, detalle = ?, resumen = ? WHERE id = ?")
      .bind(ahora, JSON.stringify(operaciones), resumen, cambio.id),
    ...operaciones.map((operacion) => escribir(env, operacion, ahora)),
    ...nuevas.map(({ id: reserva }) => anotar(env, reserva, usuario, ahora)),
  ])
  const codigos = []
  for (const { id: reserva } of nuevas)
    codigos.push((await env.DB.prepare("SELECT code FROM reservations WHERE id = ?").bind(reserva).first())?.code)
  return { texto: codigos.length ? `Guardado en Epic con el código ${codigos.join(", ")}.` : "Guardado en Epic." }
}

/** Nada se borra: una reserva creada se cancela y un registro creado queda inactivo. */
export async function deshacer(env, { id }, ahora) {
  const cambio = await leerCambio(env, String(id))
  if (!cambio || cambio.estado !== "guardado") throw new Aviso("Ese cambio no se puede deshacer.")
  const inversas = JSON.parse(cambio.detalle).map((operacion) => {
    if (operacion.tipo === "cambiar") return { ...operacion, antes: operacion.despues, despues: operacion.antes }
    if (operacion.tabla === "reservations")
      return { ...operacion, tipo: "cambiar", antes: { status: operacion.despues.status }, despues: { status: "cancelled" } }
    if (operacion.tabla === "agente_pagos") return { ...operacion, tipo: "quitar" }
    return { ...operacion, tipo: "cambiar", antes: { active: 1 }, despues: { active: 0 } }
  })
  await comprobar(env, inversas)
  await env.DB.batch([
    env.DB.prepare("UPDATE agente_cambios SET estado = 'deshecho', deshecho_en = ? WHERE id = ?").bind(ahora, cambio.id),
    ...inversas.map((operacion) =>
      operacion.tipo === "quitar"
        ? env.DB.prepare("DELETE FROM agente_pagos WHERE id = ? AND organization_id = ?").bind(operacion.id, env.ORGANIZACION_ID)
        : escribir(env, operacion, ahora),
    ),
  ])
  return { texto: "Listo, volvió a como estaba." }
}

export async function historial(env) {
  const { results } = await env.DB.prepare(
    `SELECT id, usuario, resumen, estado, guardado_en, detalle FROM agente_cambios
     WHERE organization_id = ? AND estado <> 'propuesto' ORDER BY guardado_en DESC LIMIT 40`,
  )
    .bind(env.ORGANIZACION_ID)
    .all()
  return results.map(({ detalle, ...cambio }) => ({
    ...cambio,
    operaciones: JSON.parse(detalle).map(({ titulo, lineas: cambios }) => ({ titulo, lineas: cambios })),
  }))
}

