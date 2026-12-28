import { autorizarEnvios, verEnvios } from "../operacion.js"
import { simplificar } from "../texto.js"
import { enCostaRica, fechaLegible, momentoSalida, sumarDias } from "../tiempo.js"
import { Aviso } from "./catalogo.js"
import { aprobar, enMinutos, guardarPropuesta, MINUTOS_ENTRE_SALIDAS } from "./cambios.js"
import { leerReservas, nombreDe, sinAsignar } from "./reservas.js"

/** Hasta aquí van juntos con un solo guía: casi todas las salidas de Epic caben en 15. */
const PERSONAS_POR_GUIA = 15
const DIAS_DE_HISTORIA = 180

const esPrivado = (nombre) => /\bprivad[oa]\b/i.test(nombre ?? "")

/** Un guía por salida; cada reserva privada lleva el suyo y un grupo grande se reparte. */
function grupos(catalogos, filas) {
  const lista = []
  for (const fila of filas) {
    const privado = esPrivado(nombreDe(catalogos, "tour", fila.tour_id))
    const abierto = lista.find(
      (grupo) =>
        !privado && !grupo.privado && grupo.hora === fila.time && grupo.tour_id === fila.tour_id &&
        grupo.personas + fila.people <= PERSONAS_POR_GUIA &&
        (grupo.guide_id === fila.guide_id || !grupo.asignado || sinAsignar(catalogos, "guia", fila.guide_id)),
    )
    const asignado = !sinAsignar(catalogos, "guia", fila.guide_id)
    if (abierto) {
      abierto.filas.push(fila)
      abierto.personas += fila.people
      if (asignado && !abierto.asignado) Object.assign(abierto, { asignado, guide_id: fila.guide_id })
    } else {
      lista.push({ hora: fila.time, tour_id: fila.tour_id, privado, personas: fila.people, filas: [fila], asignado, guide_id: asignado ? fila.guide_id : null })
    }
  }
  return lista
}

/** Desde aquí Epic suele mandar un equipo, como "Cesar & Vega". */
const PERSONAS_DE_EQUIPO = 10

/** Quien lleva el tour lleva también su versión privada o prepagada. */
const familia = (tour) =>
  simplificar(tour ?? "").replace(/\b(privad[oa]|prepagado|con tiquetes|incluido|intrepid)\b/g, "").replace(/\s+/g, " ").trim()

/** Las personas detrás de un guía: "Cesar & Vega" ocupa a los dos. */
function miembros(catalogos, id) {
  const guia = catalogos.guia.find((fila) => fila.id === id)
  if (!guia?.name.includes("&")) return [id]
  return guia.name.split("&").map((parte) => {
    const iguales = catalogos.guia.filter(({ name }) => !name.includes("&") && ` ${simplificar(name)} `.includes(` ${simplificar(parte)} `))
    return iguales.length === 1 ? iguales[0].id : simplificar(parte)
  })
}

/** Un guía libre que ya ha llevado ese tour, repartiendo las salidas según cuánto lo lleva cada uno. */
function sugerirGuia(catalogos, historia, delDia, grupo, cargas) {
  const contar = (iguales) => {
    const veces = new Map()
    for (const { tour_id, guide_id } of historia)
      if (guide_id && iguales(tour_id)) veces.set(guide_id, (veces.get(guide_id) ?? 0) + 1)
    return veces
  }
  const suya = familia(nombreDe(catalogos, "tour", grupo.tour_id))
  const cerca = delDia.filter(
    (otra) =>
      otra.guide_id && otra.time && grupo.hora && !grupo.filas.some(({ id }) => id === otra.id) &&
      Math.abs(enMinutos(otra.time) - enMinutos(grupo.hora)) < MINUTOS_ENTRE_SALIDAS,
  )
  const ocupados = new Set(cerca.flatMap(({ guide_id }) => miembros(catalogos, guide_id)))
  const mejor = (veces, equipo) =>
    catalogos.guia
      .filter(({ id, name, active }) =>
        active && veces.has(id) && name.includes("&") === equipo && !sinAsignar(catalogos, "guia", id) &&
        !miembros(catalogos, id).some((uno) => ocupados.has(uno)))
      .map((guia) => ({ guia, peso: veces.get(guia.id) / (1 + Math.max(...miembros(catalogos, guia.id).map((uno) => cargas.get(uno) ?? 0))) }))
      .sort((a, b) => b.peso - a.peso)[0]?.guia
  const deEste = contar((tour) => tour === grupo.tour_id)
  const parecidos = contar((tour) => suya && familia(nombreDe(catalogos, "tour", tour)) === suya)
  const tipos = grupo.personas >= PERSONAS_DE_EQUIPO ? [true, false] : [false]
  for (const equipo of tipos)
    for (const [veces, que] of [[deEste, "este tour"], [parecidos, "tours parecidos"]]) {
      const guia = mejor(veces, equipo)
      if (!guia) continue
      const cuantas = veces.get(guia.id)
      return { id: guia.id, motivo: `Ha llevado ${que} ${cuantas} ${cuantas === 1 ? "vez" : "veces"} en los últimos seis meses.` }
    }
  return null
}

const anotar = (catalogos, cargas, guia) => {
  for (const uno of guia ? miembros(catalogos, guia) : []) cargas.set(uno, (cargas.get(uno) ?? 0) + 1)
}

/** Las salidas de un día con su guía, o con el que se propone. Anota cada una en `cargas`. */
function armarDia(catalogos, historia, filas, cargas) {
  // Copias: aquí se van anotando las sugerencias para no dar el mismo guía a dos salidas juntas.
  const delDia = filas.map((fila) => ({ ...fila }))
  const lista = grupos(catalogos, delDia.map((fila) => ({ ...fila })))
  for (const { asignado, guide_id } of lista) if (asignado) anotar(catalogos, cargas, guide_id)
  return lista.map((grupo) => {
    const sugerido = grupo.asignado ? null : sugerirGuia(catalogos, historia, delDia, grupo, cargas)
    const guia = grupo.asignado ? grupo.guide_id : (sugerido?.id ?? null)
    if (sugerido) anotar(catalogos, cargas, guia)
    for (const fila of delDia) if (grupo.filas.some(({ id }) => id === fila.id)) fila.guide_id = guia
    return {
      hora: grupo.hora,
      tour: nombreDe(catalogos, "tour", grupo.tour_id) ?? "Sin tour",
      personas: grupo.personas,
      guia,
      asignado: grupo.asignado,
      motivo: sugerido?.motivo ?? null,
      reservas: grupo.filas.map((fila) => ({
        id: fila.id, codigo: fila.code, cliente: fila.customer_name, personas: fila.people,
        hotel: nombreDe(catalogos, "hotel", fila.hotel_id) ?? fila.pickup_point,
        guia: sinAsignar(catalogos, "guia", fila.guide_id) ? null : fila.guide_id,
        chofer: sinAsignar(catalogos, "chofer", fila.driver_id) ? null : fila.driver_id,
        nota: fila.note,
      })),
    }
  })
}

const asignables = (catalogos, tipo) =>
  catalogos[tipo].filter(({ id, active }) => active && !sinAsignar(catalogos, tipo, id)).map(({ id, name }) => ({ id, nombre: name }))

export async function verOperacion(env, catalogos, fechaPedida, ahora) {
  const { fecha: hoy } = enCostaRica(ahora)
  const fecha = fechaPedida && momentoSalida(fechaPedida, "12:00") ? fechaPedida : sumarDias(hoy, 1)
  const historia = (await leerReservas(env, sumarDias(fecha, -DIAS_DE_HISTORIA), fecha)).filter(({ status }) => status !== "cancelled")
  const salidas = armarDia(catalogos, historia.filter(({ date }) => date < fecha), historia.filter(({ date }) => date === fecha), new Map())
  return { fecha, salidas, guias: asignables(catalogos, "guia"), choferes: asignables(catalogos, "chofer") }
}

/** Un guía propuesto para cada salida próxima que no tiene, sin choques y repartidas entre todos. */
export async function verReparto(env, catalogos, ahora) {
  const { fecha: hoy } = enCostaRica(ahora)
  const filas = (await leerReservas(env, sumarDias(hoy, -DIAS_DE_HISTORIA))).filter(({ status }) => status !== "cancelled")
  const historia = filas.filter(({ date }) => date < hoy)
  const proximas = filas.filter(({ date }) => date >= hoy)
  const cargas = new Map()
  const dias = [...new Set(proximas.map(({ date }) => date))].flatMap((fecha) => {
    const salidas = armarDia(catalogos, historia, proximas.filter(({ date }) => date === fecha), cargas)
      .filter(({ hora, asignado }) => !asignado && !(hora && momentoSalida(fecha, hora) <= ahora))
    return salidas.length ? [{ fecha, salidas }] : []
  })
  return { hoy, dias, guias: asignables(catalogos, "guia") }
}

/** Cambia guías y choferes de las filas dadas. El botón es la aprobación, y se puede deshacer. */
async function asignar(env, catalogos, filas, asignaciones, resumen, usuario, ahora) {
  if (!Array.isArray(asignaciones) || asignaciones.length > 200) throw new Aviso("No entendí lo que quieres guardar.")
  const permitido = (tipo, id) => {
    if (id && !catalogos[tipo].some((fila) => fila.id === id)) throw new Aviso("Uno de los nombres ya no está en Epic. Vuelve a abrir la operación.")
    return id || null
  }
  const operaciones = asignaciones.flatMap(({ id, guia, chofer, antes }) => {
    const fila = filas.find((una) => una.id === id && una.status !== "cancelled")
    if (!fila) throw new Aviso("Una reserva cambió mientras tanto. Vuelve a abrir la operación.")
    const actuales = {
      guide_id: sinAsignar(catalogos, "guia", fila.guide_id) ? null : fila.guide_id,
      driver_id: sinAsignar(catalogos, "chofer", fila.driver_id) ? null : fila.driver_id,
    }
    const nuevos = { guide_id: permitido("guia", guia), driver_id: chofer === undefined ? actuales.driver_id : permitido("chofer", chofer) }
    if (antes && (antes.guia !== actuales.guide_id || (chofer !== undefined && antes.chofer !== actuales.driver_id)))
      throw new Aviso(`Alguien cambió la reserva ${fila.code} mientras tanto. Vuelve a abrir la operación.`)
    const cambian = Object.keys(nuevos).filter((columna) => nuevos[columna] !== actuales[columna])
    if (!cambian.length) return []
    const elegir = (origen) => Object.fromEntries(cambian.map((columna) => [columna, origen[columna]]))
    const nombre = { guide_id: ["Guía", "guia"], driver_id: ["Chofer", "chofer"] }
    return [{
      tipo: "cambiar", tabla: "reservations", id: fila.id, antes: elegir(fila), despues: elegir(nuevos),
      titulo: `${fila.code}, ${fila.customer_name}, ${fechaLegible(fila.date)} ${fila.time ?? "sin hora"}`,
      lineas: cambian.map((columna) => ({
        campo: nombre[columna][0],
        antes: nombreDe(catalogos, nombre[columna][1], fila[columna]) ?? "Sin definir",
        despues: nombreDe(catalogos, nombre[columna][1], nuevos[columna]) ?? "Sin definir",
      })),
      avisos: [],
    }]
  })
  if (operaciones.length) {
    const { id } = await guardarPropuesta(env, operaciones, usuario, ahora)
    await aprobar(env, { id }, usuario, ahora)
    await env.DB.prepare("UPDATE agente_cambios SET resumen = ? WHERE id = ?")
      .bind(`${resumen}: ${operaciones.length} ${operaciones.length === 1 ? "reserva" : "reservas"}`, id)
      .run()
  }
  return operaciones.length
}

/** Guarda guías y choferes de las reservas de un día. */
export async function guardarOperacion(env, catalogos, { fecha, asignaciones }, usuario, ahora) {
  if (!momentoSalida(String(fecha), "12:00")) throw new Aviso("No entendí la operación que quieres guardar.")
  const cambios = await asignar(env, catalogos, await leerReservas(env, fecha, fecha), asignaciones, `Operación del ${fechaLegible(fecha)}`, usuario, ahora)
  return { texto: cambios ? `Operación del ${fechaLegible(fecha)} guardada en Epic.` : "No había cambios que guardar." }
}

/** Guarda los guías repartidos en varios días. */
export async function guardarReparto(env, catalogos, { asignaciones }, usuario, ahora) {
  const filas = await leerReservas(env, enCostaRica(ahora).fecha)
  const lista = (Array.isArray(asignaciones) ? asignaciones : []).map(({ id, guia, antes }) => ({ id, guia, antes: { guia: antes } }))
  return { guardadas: await asignar(env, catalogos, filas, lista, "Reparto de guías", usuario, ahora) }
}

export const esDueno = (env, usuario) => usuario?.trim().toLowerCase() === env.CORREO_DUENO?.trim().toLowerCase()

/** Guarda lo que el dueño tiene en pantalla y lo manda a los guías. */
export async function autorizarOperacion(env, catalogos, cuerpo, usuario, ahora) {
  if (!esDueno(env, usuario)) throw new Aviso("Solo el dueño puede autorizar el envío a los guías.")
  const { fecha, asignaciones } = cuerpo
  if (String(fecha) < enCostaRica(ahora).fecha) throw new Aviso("Esa operación ya pasó.")
  const vistas = new Set((Array.isArray(asignaciones) ? asignaciones : []).map(({ id }) => id))
  const delDia = (await leerReservas(env, fecha, fecha)).filter(({ status }) => status !== "cancelled")
  if (delDia.some(({ id }) => !vistas.has(id))) throw new Aviso("Entró otra reserva mientras tanto. Vuelve a abrir la operación para verla.")
  await guardarOperacion(env, catalogos, cuerpo, usuario, ahora)
  await autorizarEnvios(env, fecha, usuario, ahora)
  return verEnvios(env, fecha)
}

