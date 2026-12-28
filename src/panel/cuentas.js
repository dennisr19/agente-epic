import { simplificar } from "../texto.js"
import { enCostaRica, fechaLegible } from "../tiempo.js"
import { Aviso, CATALOGOS, parecidos } from "./catalogo.js"
import { leerReservas, nombreDe, sinAsignar, total } from "./reservas.js"
import { dolares } from "./valores.js"

const COLUMNAS = {
  guia: { persona: "guide_id", pagado: "guide_paid_at" },
  agente: { persona: "agent_id", pagado: "agent_commission_paid_at" },
}
const MAXIMO_PERSONAS = 6
const plural = (cantidad, uno, varios = `${uno}s`) => `${cantidad} ${cantidad === 1 ? uno : varios}`
const redondear = (monto) => Math.round(monto * 100) / 100
const esFecha = (valor) => /^\d{4}-\d{2}-\d{2}$/.test(valor ?? "")

export const leerReglas = async (env) =>
  (await env.DB.prepare("SELECT * FROM agente_pagos WHERE organization_id = ?").bind(env.ORGANIZACION_ID).all()).results

/** La más específica: de esa persona en ese tour, de esa persona, de ese tour y, al final, la general. */
export function reglaPara(reglas, tipo, persona, tour) {
  const buscar = (personaId, tourId) =>
    reglas.find((regla) => regla.tipo === tipo && regla.persona_id === personaId && regla.tour_id === tourId)
  return buscar(persona, tour) ?? buscar(persona, null) ?? buscar(null, tour) ?? buscar(null, null)
}

export const describirRegla = ({ modo, valor }) =>
  modo === "porcentaje" ? `${valor}% de lo facturado` : `${dolares(valor)} por ${modo === "salida" ? "salida" : "persona"}`

/** Reservas de la misma fecha, hora y tour son una sola salida: así cuenta Epic los pagos a guías. */
function agruparSalidas(filas) {
  const salidas = new Map()
  for (const fila of filas) {
    const clave = `${fila.date}|${fila.time}|${fila.tour_id}`
    const salida = salidas.get(clave) ?? { tour: fila.tour_id, reservas: 0, personas: 0, facturado: 0 }
    salida.reservas += 1
    salida.personas += fila.people
    salida.facturado += total(fila)
    salidas.set(clave, salida)
  }
  return [...salidas.values()]
}

const pago = ({ modo, valor }, salida) =>
  modo === "salida" ? valor : modo === "persona" ? valor * salida.personas : (valor * salida.facturado) / 100

export function calcularCuenta(catalogos, reglas, tipo, persona, filas) {
  const equipo = tipo === "guia" && persona.name.includes("&")
  const grupos = new Map()
  let debe = 0
  let faltan = 0
  for (const salida of agruparSalidas(filas)) {
    const regla = equipo
      ? reglas.find((una) => una.tipo === tipo && una.persona_id === persona.id && [null, salida.tour].includes(una.tour_id))
      : reglaPara(reglas, tipo, persona.id, salida.tour)
    if (regla) debe += pago(regla, salida)
    else faltan += 1
    const grupo = grupos.get(salida.tour) ?? { salidas: 0, personas: 0, facturado: 0, debe: 0, regla }
    grupo.salidas += 1
    grupo.personas += salida.personas
    grupo.facturado += salida.facturado
    grupo.debe += regla ? pago(regla, salida) : 0
    grupos.set(salida.tour, grupo)
  }
  return {
    nombre: persona.name,
    debe: redondear(debe),
    faltan,
    reservas: filas.length,
    salidas: [...grupos.values()].reduce((suma, { salidas }) => suma + salidas, 0),
    personas: filas.reduce((suma, { people }) => suma + people, 0),
    facturado: redondear(filas.reduce((suma, fila) => suma + total(fila), 0)),
    sinTarifa: filas.filter(({ net_rate_cents }) => !net_rate_cents).length,
    filas: [...grupos].map(([tour, grupo]) => [
      nombreDe(catalogos, "tour", tour) ?? "Sin tour",
      String(grupo.salidas),
      String(grupo.personas),
      dolares(redondear(grupo.facturado)),
      grupo.regla ? describirRegla(grupo.regla) : "Falta definirlo",
      grupo.regla ? dolares(redondear(grupo.debe)) : "Sin calcular",
    ]),
  }
}

function buscarPersonas(catalogos, tipo, nombre) {
  const palabras = simplificar(nombre).split(" ")
  const personas = parecidos(catalogos[tipo], nombre)
  if (tipo !== "guia") return personas
  // "Cesar & Vega" también son salidas de César: se muestran aparte.
  const equipos = catalogos.guia.filter(({ name }) => {
    if (!name.includes("&")) return false
    return name.split("&").some((parte) => {
      const clave = simplificar(parte)
      return palabras.includes(clave) || personas.some((persona) => ` ${simplificar(persona.name)} `.includes(` ${clave} `))
    })
  })
  return [...new Set([...personas.filter(({ name }) => !name.includes("&")), ...equipos])]
}

/** Lo que el modelo suele dejar sin decir de un pago: si es de un guía o de un agente, y qué es "este mes". */
export function completarPagos(catalogos, plan, texto, ahora) {
  const dicho = /comisi[oó]n/i.test(texto) ? "agente" : /\bgu[ií]as?\b/i.test(texto) ? "guia" : null
  const deQuien = (nombre) => {
    const posibles = ["guia", "agente"].filter((tipo) => nombre && parecidos(catalogos[tipo], nombre).length)
    return posibles.length === 1 ? posibles[0] : null
  }
  if (plan.intencion === "deuda") {
    if (!COLUMNAS[plan.catalogo]) plan.catalogo = dicho
    if (/\beste mes\b/i.test(texto)) plan.desde ??= `${enCostaRica(ahora).fecha.slice(0, 7)}-01`
  }
  for (const cambio of Array.isArray(plan.cambios) ? plan.cambios : []) {
    if (!["regla_pago", "marcar_pago"].includes(cambio?.accion)) continue
    // Sin nombre valdría para todos, así que eso tiene que estar dicho.
    if (!cambio.nombre?.trim() && !/\b(tod[oa]s|cada)\b/i.test(texto)) {
      const escrito = ` ${simplificar(texto)} `
      const nombrados = ["agente", "guia"].flatMap((tipo) =>
        catalogos[tipo].filter(({ name }) => escrito.includes(` ${simplificar(name)} `)).map(({ name }) => ({ tipo, name })),
      )
      if (nombrados.length !== 1) throw new Aviso("¿A quién se le paga así? Dime el nombre, o que es para todos.")
      const [{ tipo, name }] = nombrados
      cambio.nombre = name
      cambio.catalogo = tipo
      cambio.campos = cambio.campos?.filter(({ campo, valor }) => campo !== "tour" || !simplificar(String(valor)).includes(simplificar(name)))
    }
    // "Los Altos" también es un hotel, pero un pago solo puede ser de un guía o de un agente.
    if (!COLUMNAS[cambio.catalogo]) cambio.catalogo = dicho ?? deQuien(cambio.nombre)
  }
  return plan
}

/** Cuánto se debe, en dólares y sin inventar: lo que no tiene regla de pago se dice aparte. */
export async function cuentas(env, catalogos, { persona, tipo, desde, hasta }, ahora) {
  const { fecha: hoy } = enCostaRica(ahora)
  const fin = esFecha(hasta) ? hasta : hoy
  const inicio = esFecha(desde) ? desde : undefined
  const [filas, reglas] = await Promise.all([leerReservas(env, inicio, fin), leerReglas(env)])
  const tipos = COLUMNAS[tipo] ? [tipo] : ["guia", "agente"]
  const periodo = inicio ? `del ${fechaLegible(inicio)} al ${fechaLegible(fin)}` : `hasta el ${fechaLegible(fin)}`
  const pendientes = (uno, id) =>
    filas.filter(
      (fila) => fila.status !== "cancelled" && fila[COLUMNAS[uno].persona] === id && fila[COLUMNAS[uno].pagado] === null,
    )

  if (!persona?.trim()) return totales(catalogos, reglas, tipos, pendientes, periodo)

  const hallados = tipos.flatMap((uno) => buscarPersonas(catalogos, uno, persona).map((fila) => ({ uno, fila })))
  if (!hallados.length) throw new Aviso(`No encontré a "${persona}" entre los guías ni los agentes de Epic.`)
  const conCuenta = hallados
    .map(({ uno, fila }) => ({ uno, ...calcularCuenta(catalogos, reglas, uno, fila, pendientes(uno, fila.id)) }))
    .filter(({ reservas }) => reservas)
  if (!conCuenta.length)
    return { texto: `${hallados.map(({ fila }) => fila.name).join(", ")}: no hay nada pendiente de pago ${periodo}.` }
  if (conCuenta.length > MAXIMO_PERSONAS)
    throw new Aviso(`Hay muchas personas con el nombre "${persona}". ¿Cuál es?`, conCuenta.slice(0, 8).map(({ nombre }) => nombre))

  return {
    bloques: conCuenta.map((cuenta) => ({
      texto: frase(cuenta, periodo),
      tabla: { columnas: ["Tour", "Salidas", "Pax", "Facturado", "Pago", "Se debe"], filas: cuenta.filas },
    })),
  }
}

function frase(cuenta, periodo) {
  const concepto = cuenta.uno === "guia" ? "como guía" : "de comisión como agente"
  const base = `${plural(cuenta.salidas, "salida")}, ${plural(cuenta.reservas, "reserva")} y ${plural(cuenta.personas, "pasajero")}`
  const partes = []
  if (cuenta.faltan < cuenta.salidas) {
    partes.push(`A ${cuenta.nombre} se le deben ${dolares(cuenta.debe)} ${concepto} ${periodo}, por ${base}.`)
    if (cuenta.faltan) partes.push(`Faltan ${plural(cuenta.faltan, "salida")} por sumar, porque no sé cuánto se le paga por ellas.`)
  } else {
    partes.push(
      `${cuenta.nombre} tiene sin pagar ${concepto} ${base} ${periodo}, que facturaron ${dolares(cuenta.facturado)}.`,
      "Epic guarda lo facturado, pero no cuánto se le paga, así que todavía no puedo darte el total que se le debe.",
      cuenta.uno === "guia"
        ? `Dímelo una sola vez, por ejemplo: "A ${cuenta.nombre} le pagamos 50 dólares por salida".`
        : `Dímelo una sola vez, por ejemplo: "${cuenta.nombre} gana 10% de comisión".`,
    )
  }
  if (cuenta.sinTarifa) partes.push(`${plural(cuenta.sinTarifa, "reserva")} sin tarifa en Epic ${cuenta.sinTarifa === 1 ? "cuenta" : "cuentan"} como $0 facturados.`)
  return partes.join(" ")
}

function totales(catalogos, reglas, tipos, pendientes, periodo) {
  return {
    bloques: tipos.map((tipo) => {
      const lista = catalogos[tipo]
        .filter(({ id }) => tipo !== "guia" || !sinAsignar(catalogos, "guia", id))
        .map((fila) => calcularCuenta(catalogos, reglas, tipo, fila, pendientes(tipo, fila.id)))
        .filter(({ reservas }) => reservas)
        .sort((a, b) => b.debe - a.debe || b.salidas - a.salidas)
      const debe = redondear(lista.reduce((suma, cuenta) => suma + cuenta.debe, 0))
      const faltan = lista.reduce((suma, cuenta) => suma + cuenta.faltan, 0)
      const aQuien = tipo === "guia" ? "guías" : "agentes"
      return {
        texto: !lista.length
          ? `No hay nada pendiente de pago a ${aQuien} ${periodo}.`
          : [
              faltan === lista.reduce((suma, { salidas }) => suma + salidas, 0)
                ? `Todavía no puedo darte el total que se les debe a los ${aQuien} ${periodo}: Epic no guarda cuánto se les paga. Dímelo una sola vez, por ejemplo: ${tipo === "guia" ? "\"A todos los guías les pagamos 50 dólares por salida\"" : `"${lista[0].nombre} gana 10% de comisión"`}.`
                : `A los ${aQuien} se les deben ${dolares(debe)} ${periodo}.`,
              faltan && `Faltan ${plural(faltan, "salida")} por sumar, porque no sé cuánto se paga por ellas.`,
            ]
              .filter(Boolean)
              .join(" "),
        tabla: lista.length
          ? {
              columnas: [CATALOGOS[tipo].nombre === "guía" ? "Guía" : "Agente", "Salidas", "Pax", "Facturado", "Se debe"],
              filas: lista.map((cuenta) => [
                cuenta.nombre,
                String(cuenta.salidas),
                String(cuenta.personas),
                dolares(cuenta.facturado),
                cuenta.faltan === cuenta.salidas ? "Falta definir el pago" : dolares(cuenta.debe),
              ]),
            }
          : undefined,
      }
    }),
  }
}

export async function resumen(env, catalogos, { desde, hasta }, ahora) {
  const { fecha: hoy } = enCostaRica(ahora)
  const inicio = esFecha(desde) ? desde : hoy
  const fin = esFecha(hasta) ? hasta : inicio
  const todas = await leerReservas(env, inicio, fin)
  const filas = todas.filter(({ status }) => status !== "cancelled")
  const porCobrar = filas.filter(({ payment_pending }) => payment_pending)
  const periodo = inicio === fin ? fechaLegible(inicio) : `${fechaLegible(inicio)} al ${fechaLegible(fin)}`
  const suma = (lista) => redondear(lista.reduce((monto, fila) => monto + total(fila), 0))
  return {
    texto: `Resumen del ${periodo}.`,
    datos: [
      ["Facturación", dolares(suma(filas))],
      ["Reservas", String(filas.length)],
      ["Pasajeros", String(filas.reduce((cantidad, { people }) => cantidad + people, 0))],
      ["Cancelaciones", String(todas.length - filas.length)],
      ["Sin guía", String(filas.filter(({ guide_id }) => sinAsignar(catalogos, "guia", guide_id)).length)],
      ["Sin chofer", String(filas.filter(({ driver_id }) => sinAsignar(catalogos, "chofer", driver_id)).length)],
      ["Por cobrar", dolares(suma(porCobrar))],
    ],
  }
}

/** Lo que dejó un período: facturado, lo que cuestan los guías, las comisiones y lo que queda. */
export async function cierre(env, catalogos, { desde, hasta }) {
  const [todas, reglas] = await Promise.all([leerReservas(env, desde, hasta), leerReglas(env)])
  const filas = todas.filter(({ status }) => status !== "cancelled")
  const suma = (lista, dato) => redondear(lista.reduce((monto, uno) => monto + dato(uno), 0))
  const facturado = suma(filas, total)
  const lista = ["guia", "agente"].flatMap((tipo) =>
    catalogos[tipo]
      .filter(({ id }) => tipo !== "guia" || !sinAsignar(catalogos, "guia", id))
      .map((persona) => ({
        tipo,
        ...calcularCuenta(catalogos, reglas, tipo, persona, filas.filter((fila) => fila[COLUMNAS[tipo].persona] === persona.id)),
        pendiente: filas.some((fila) => fila[COLUMNAS[tipo].persona] === persona.id && fila[COLUMNAS[tipo].pagado] === null),
      }))
      .filter(({ reservas }) => reservas),
  )
  const costo = (tipo) => suma(lista.filter((uno) => uno.tipo === tipo), ({ debe }) => debe)
  const falta = (tipo) => lista.some((uno) => uno.tipo === tipo && uno.faltan)
  const monto = (tipo) => (!falta(tipo) ? dolares(costo(tipo)) : costo(tipo) ? `${dolares(costo(tipo))}, incompleto` : "Falta definir el pago")
  const sinPago = lista.filter(({ faltan }) => faltan).map(({ nombre }) => nombre)
  const sinTarifa = filas.filter(({ net_rate_cents }) => !net_rate_cents).map(({ code }) => code)
  const sinGuia = filas.filter(({ guide_id }) => sinAsignar(catalogos, "guia", guide_id)).map(({ code }) => code)
  return {
    texto: [
      `Semana del ${fechaLegible(desde)} al ${fechaLegible(hasta)}.`,
      sinPago.length
        ? `Para darte la ganancia me falta saber cuánto se le paga a ${sinPago.join(", ")}. Dímelo una sola vez en el chat, por ejemplo: "A todos los guías les pagamos 50 dólares por salida".`
        : "La ganancia es antes de otros gastos, como entradas, transporte o alimentación.",
      sinTarifa.length && `Sin tarifa, cuentan como $0: ${sinTarifa.join(", ")}.`,
      sinGuia.length && `Sin guía anotado: ${sinGuia.join(", ")}.`,
    ].filter(Boolean).join(" "),
    datos: [
      ["Facturado", dolares(facturado)],
      ["Por cobrar", dolares(suma(filas.filter(({ payment_pending }) => payment_pending), total))],
      ["Reservas", String(filas.length)],
      ["Pasajeros", String(filas.reduce((cantidad, { people }) => cantidad + people, 0))],
      ["Guías", monto("guia")],
      ["Comisiones", monto("agente")],
      ["Ganancia", sinPago.length ? "Sin calcular" : dolares(redondear(facturado - costo("guia") - costo("agente")))],
    ],
    tabla: lista.length
      ? {
          columnas: ["Nombre", "Es", "Salidas", "Facturado", "Gana", "Pago"],
          filas: lista.map((uno) => [
            uno.nombre, uno.tipo === "guia" ? "Guía" : "Agente", String(uno.salidas), dolares(uno.facturado),
            uno.faltan === uno.salidas ? "Falta definirlo" : dolares(uno.debe), uno.pendiente ? "Pendiente" : "Pagado",
          ]),
        }
      : undefined,
  }
}

const RANKING = { tour: "tour_id", guia: "guide_id", chofer: "driver_id", agente: "agent_id", hotel: "hotel_id" }

export async function ranking(env, catalogos, { catalogo, desde, hasta }, ahora) {
  const columna = RANKING[catalogo]
  if (!columna) throw new Aviso("Puedo comparar tours, guías, choferes, agentes u hoteles. ¿Cuál quieres?")
  const { fecha: hoy } = enCostaRica(ahora)
  const inicio = esFecha(desde) ? desde : `${hoy.slice(0, 7)}-01`
  const fin = esFecha(hasta) ? hasta : hoy
  const grupos = new Map()
  for (const fila of await leerReservas(env, inicio, fin)) {
    if (fila.status === "cancelled" || !fila[columna]) continue
    const grupo = grupos.get(fila[columna]) ?? { reservas: 0, personas: 0, monto: 0 }
    grupo.reservas += 1
    grupo.personas += fila.people
    grupo.monto += total(fila)
    grupos.set(fila[columna], grupo)
  }
  const orden = [...grupos].sort(([, a], [, b]) => b.monto - a.monto).slice(0, 10)
  if (!orden.length) return { texto: `No hay datos del ${fechaLegible(inicio)} al ${fechaLegible(fin)}.` }
  const titulo = CATALOGOS[catalogo].nombre
  return {
    texto: `Por facturación, del ${fechaLegible(inicio)} al ${fechaLegible(fin)}.`,
    tabla: {
      columnas: [titulo[0].toUpperCase() + titulo.slice(1), "Reservas", "Pax", "Facturado"],
      filas: orden.map(([id, grupo]) => [
        nombreDe(catalogos, catalogo, id) ?? "Sin nombre",
        String(grupo.reservas),
        String(grupo.personas),
        dolares(redondear(grupo.monto)),
      ]),
    },
  }
}
