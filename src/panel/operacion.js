import { numeroWhatsApp } from "../texto.js"
import { enCostaRica, fechaLegible, momentoSalida, sumarDias } from "../tiempo.js"
import { Aviso } from "./catalogo.js"
import { chocaCon, guardarPropuesta, aprobar } from "./cambios.js"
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

/** El guía libre que más ha llevado ese tour, y a igualdad el que tiene menos salidas ese día. */
function sugerirGuia(catalogos, historia, delDia, grupo) {
  const [muestra] = grupo.filas
  const veces = new Map()
  for (const { tour_id, guide_id } of historia)
    if (tour_id === grupo.tour_id && guide_id) veces.set(guide_id, (veces.get(guide_id) ?? 0) + 1)
  const cargas = new Map()
  for (const { guide_id } of delDia) if (guide_id) cargas.set(guide_id, (cargas.get(guide_id) ?? 0) + 1)
  const ocupado = (guia) =>
    delDia.some((otra) => otra.guide_id === guia && otra.time === grupo.hora && !grupo.filas.some(({ id }) => id === otra.id)) ||
    chocaCon(delDia, muestra, guia)
  const [mejor] = catalogos.guia
    .filter(({ id, name, active }) => active && !name.includes("&") && !sinAsignar(catalogos, "guia", id) && veces.has(id) && !ocupado(id))
    .sort((a, b) => veces.get(b.id) - veces.get(a.id) || (cargas.get(a.id) ?? 0) - (cargas.get(b.id) ?? 0))
  if (!mejor) return null
  return { id: mejor.id, motivo: `Ha llevado este tour ${veces.get(mejor.id)} ${veces.get(mejor.id) === 1 ? "vez" : "veces"} en los últimos seis meses.` }
}

const mensajeGuia = (catalogos, fecha, guia, filas) =>
  [
    `Hola ${guia}. Esta es tu operación de Epic Adventures para el ${fechaLegible(fecha)}:`,
    ...filas.map((fila) =>
      [
        `${fila.time ?? "Hora por confirmar"}, ${nombreDe(catalogos, "tour", fila.tour_id) ?? "tour por confirmar"}`,
        `${fila.customer_name}, ${fila.people} pax`,
        fila.hotel_id && `hotel ${nombreDe(catalogos, "hotel", fila.hotel_id)}`,
        fila.pickup_point && `recogida ${fila.pickup_point}`,
        !sinAsignar(catalogos, "chofer", fila.driver_id) && `chofer ${nombreDe(catalogos, "chofer", fila.driver_id)}`,
      ]
        .filter(Boolean)
        .join(", "),
    ),
    "Por favor, confirma que la recibiste.",
  ].join("\n")

export async function verOperacion(env, catalogos, fechaPedida, ahora) {
  const { fecha: hoy } = enCostaRica(ahora)
  const fecha = fechaPedida && momentoSalida(fechaPedida, "12:00") ? fechaPedida : sumarDias(hoy, 1)
  const historia = (await leerReservas(env, sumarDias(fecha, -DIAS_DE_HISTORIA), fecha)).filter(({ status }) => status !== "cancelled")
  // Copias: aquí se van anotando las sugerencias para no dar el mismo guía a dos salidas juntas.
  const delDia = historia.filter(({ date }) => date === fecha).map((fila) => ({ ...fila }))
  const previas = historia.filter(({ date }) => date < fecha)
  const salidas = grupos(catalogos, delDia.map((fila) => ({ ...fila }))).map((grupo) => {
    const sugerido = grupo.asignado ? null : sugerirGuia(catalogos, previas, delDia, grupo)
    const guia = grupo.asignado ? grupo.guide_id : (sugerido?.id ?? null)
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
  const opciones = (tipo) =>
    catalogos[tipo].filter(({ id, active }) => active && !sinAsignar(catalogos, tipo, id)).map(({ id, name }) => ({ id, nombre: name }))
  return { fecha, salidas, guias: opciones("guia"), choferes: opciones("chofer") }
}

export async function mensajes(env, catalogos, fecha) {
  const porGuia = new Map()
  for (const fila of await leerReservas(env, fecha, fecha)) {
    if (fila.status !== "confirmed" || sinAsignar(catalogos, "guia", fila.guide_id)) continue
    porGuia.set(fila.guide_id, [...(porGuia.get(fila.guide_id) ?? []), fila])
  }
  return [...porGuia].map(([id, filas]) => {
    const guia = catalogos.guia.find((fila) => fila.id === id)
    return { guia: guia.name, telefono: numeroWhatsApp(guia.phone), texto: mensajeGuia(catalogos, fecha, guia.name, filas) }
  })
}

/** Guarda guías y choferes de las reservas de un día. El botón es la aprobación. */
export async function guardarOperacion(env, catalogos, { fecha, asignaciones }, usuario, ahora) {
  if (!momentoSalida(String(fecha), "12:00") || !Array.isArray(asignaciones) || asignaciones.length > 200)
    throw new Aviso("No entendí la operación que quieres guardar.")
  const filas = await leerReservas(env, fecha, fecha)
  const permitido = (tipo, id) => {
    if (id && !catalogos[tipo].some((fila) => fila.id === id)) throw new Aviso("Uno de los nombres ya no está en Epic. Vuelve a abrir la operación.")
    return id || null
  }
  const operaciones = asignaciones.flatMap(({ id, guia, chofer, antes }) => {
    const fila = filas.find((una) => una.id === id && una.status !== "cancelled")
    if (!fila) throw new Aviso("Una reserva cambió mientras tanto. Vuelve a abrir la operación.")
    const nuevos = { guide_id: permitido("guia", guia), driver_id: permitido("chofer", chofer) }
    const actuales = {
      guide_id: sinAsignar(catalogos, "guia", fila.guide_id) ? null : fila.guide_id,
      driver_id: sinAsignar(catalogos, "chofer", fila.driver_id) ? null : fila.driver_id,
    }
    if (antes && (antes.guia !== actuales.guide_id || antes.chofer !== actuales.driver_id))
      throw new Aviso(`Alguien cambió la reserva ${fila.code} mientras tanto. Vuelve a abrir la operación.`)
    const cambian = Object.keys(nuevos).filter((columna) => nuevos[columna] !== actuales[columna])
    if (!cambian.length) return []
    const elegir = (origen) => Object.fromEntries(cambian.map((columna) => [columna, origen[columna]]))
    const nombre = { guide_id: ["Guía", "guia"], driver_id: ["Chofer", "chofer"] }
    return [{
      tipo: "cambiar", tabla: "reservations", id: fila.id, antes: elegir(fila), despues: elegir(nuevos),
      titulo: `${fila.code}, ${fila.customer_name}, ${fila.time ?? "sin hora"}`,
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
      .bind(`Operación del ${fechaLegible(fecha)}: ${operaciones.length} ${operaciones.length === 1 ? "reserva" : "reservas"}`, id)
      .run()
  }
  return {
    texto: operaciones.length ? `Operación del ${fechaLegible(fecha)} guardada en Epic.` : "No había cambios que guardar.",
    mensajes: await mensajes(env, catalogos, fecha),
  }
}

