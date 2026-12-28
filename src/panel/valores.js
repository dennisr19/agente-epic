import { momentoSalida, sumarDias } from "../tiempo.js"
import { Aviso, resolver } from "./catalogo.js"

export const ESTADOS = { confirmed: "Confirmada", completed: "Completada", cancelled: "Cancelada" }

export const RESERVA = {
  fecha: { col: "date", tipo: "fecha", obligatorio: true },
  hora: { col: "time", tipo: "hora", obligatorio: true },
  cliente: { col: "customer_name", tipo: "texto", max: 160, obligatorio: true },
  personas: { col: "people", tipo: "entero", obligatorio: true },
  tour: { col: "tour_id", tipo: "catalogo", catalogo: "tour", obligatorio: true },
  hotel: { col: "hotel_id", tipo: "catalogo", catalogo: "hotel" },
  recogida: { col: "pickup_point", tipo: "texto", max: 240 },
  guia: { col: "guide_id", tipo: "catalogo", catalogo: "guia" },
  chofer: { col: "driver_id", tipo: "catalogo", catalogo: "chofer" },
  agente: { col: "agent_id", tipo: "catalogo", catalogo: "agente" },
  tarifa: { col: "net_rate_cents", tipo: "dinero" },
  deposito: { col: "deposit_cents", tipo: "dinero" },
  pago_pendiente: { col: "payment_pending", tipo: "si_no" },
  estado: { col: "status", tipo: "opcion", opciones: ESTADOS },
  nota: { col: "note", tipo: "texto", max: 2000 },
}

export const NOMBRES = {
  fecha: "Fecha", hora: "Hora", cliente: "Cliente", personas: "Personas", tour: "Tour", hotel: "Hotel",
  recogida: "Recogida", guia: "Guía", chofer: "Chofer", agente: "Agente", tarifa: "Tarifa por persona",
  deposito: "Depósito", pago_pendiente: "Pago pendiente", estado: "Estado", nota: "Nota", nombre: "Nombre",
  descripcion: "Descripción", precio: "Precio", tipo: "Tipo", alimentacion: "Alimentación", activo: "Activo",
  telefono: "Teléfono", correo: "Correo", licencia: "Licencia", direccion: "Dirección", empresa: "Empresa",
}

export const dolares = (monto) =>
  `$${monto.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(monto) ? 0 : 2, maximumFractionDigits: 2 })}`

/** "7:30", "7:30 pm" o "2pm" a `HH:MM`. */
export function normalizarHora(texto) {
  const partes = /^(\d{1,2})(?:[:.h](\d{2}))?\s*([ap])?\.?\s?m?\.?$/i.exec(texto.trim())
  if (!partes) return null
  const [, horas, minutos = "00", mitad] = partes
  let hora = Number(horas)
  if (mitad) {
    if (hora < 1 || hora > 12) return null
    hora = (hora % 12) + (mitad.toLowerCase() === "p" ? 12 : 0)
  } else if (!/[:.h]/i.test(texto)) return null
  const valor = `${String(hora).padStart(2, "0")}:${minutos}`
  return momentoSalida("2026-01-01", valor) ? valor : null
}

/** "+1" suma días a una fecha, minutos a una hora y unidades a un número. */
function relativo(definicion, desplazamiento, actual) {
  if (actual === null || actual === undefined) return null
  if (definicion.tipo === "fecha") return sumarDias(actual, desplazamiento)
  if (definicion.tipo === "hora") {
    const [horas, minutos] = actual.split(":").map(Number)
    const total = horas * 60 + minutos + desplazamiento
    if (total < 0 || total >= 1440) return null
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`
  }
  if (definicion.tipo === "dinero") return actual + Math.round(desplazamiento * 100)
  return actual + desplazamiento
}

const vacio = (valor) =>
  valor === null || valor === undefined || /^\s*(null|ningun[oa]?|nadie|sin|vac[ií]o|-)?\s*$/i.test(String(valor))

/** Convierte lo que escribió la persona en el valor de la columna, o avisa por qué no se puede. */
export function convertir(catalogos, campo, definicion, valor, actual) {
  const nombre = NOMBRES[campo].toLowerCase()
  const invalido = () => new Aviso(`No entendí el valor de ${nombre}: "${valor}".`)
  if (vacio(valor)) {
    if (definicion.obligatorio || definicion.tipo === "opcion") throw new Aviso(`Falta ${nombre}.`)
    return definicion.tipo === "dinero" || definicion.tipo === "si_no" ? 0 : null
  }
  const texto = String(valor).trim()
  const salto = /^[+-]\s?\d+(\.\d+)?$/.test(texto) && ["fecha", "hora", "entero", "dinero"].includes(definicion.tipo)
  if (salto) {
    const nuevo = relativo(definicion, Number(texto.replace(/\s/g, "")), actual)
    if (nuevo === null || (typeof nuevo === "number" && nuevo < 0)) throw invalido()
    if (definicion.tipo === "entero" && (nuevo < 1 || !Number.isInteger(nuevo))) throw invalido()
    return nuevo
  }
  switch (definicion.tipo) {
    case "fecha":
      if (!momentoSalida(texto, "12:00")) throw invalido()
      return texto
    case "hora": {
      const hora = normalizarHora(texto)
      if (!hora) throw invalido()
      return hora
    }
    case "entero": {
      const numero = Number(texto)
      if (!Number.isInteger(numero) || numero < 1 || numero > 200) throw invalido()
      return numero
    }
    case "dinero": {
      // Epic guarda todo en dólares: un monto en colones no se convierte a ciegas.
      if (/₡|colon|crc/i.test(texto)) throw new Aviso(`Epic guarda los montos en dólares. Dime ${nombre} en dólares.`)
      const monto = Number(texto.replace(/usd|d[oó]lares|[$\s]/gi, "").replace(/,(?=\d{3}\b)/g, ""))
      if (!Number.isFinite(monto) || monto < 0 || monto > 1_000_000) throw invalido()
      return Math.round(monto * 100)
    }
    case "si_no":
      if (/^(s[ií]|true|1|verdadero|activ[oa]|pendiente)$/i.test(texto)) return 1
      if (/^(no|false|0|falso|inactiv[oa]|pagad[oa])$/i.test(texto)) return 0
      throw invalido()
    case "opcion": {
      const clave = Object.keys(definicion.opciones).find(
        (opcion) => opcion === texto.toLowerCase() || definicion.opciones[opcion].toLowerCase() === texto.toLowerCase(),
      )
      if (!clave) throw invalido()
      return clave
    }
    case "correo":
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(texto) || texto.length > 254) throw invalido()
      return texto
    case "catalogo":
      return resolver(catalogos, definicion.catalogo, texto).id
    default:
      // Los números de tarjeta no se guardan en Epic, tampoco dentro de una nota.
      if (/(?:\d[ -]?){13,19}/.test(texto)) throw new Aviso("Quita el número de tarjeta: no se guarda en Epic.")
      if (texto.length > definicion.max) throw new Aviso(`El texto de ${nombre} es demasiado largo.`)
      return texto
  }
}

/** El valor de la columna como lo lee una persona. */
export function mostrar(catalogos, definicion, valor) {
  if (definicion.tipo === "si_no") return valor ? "Sí" : "No"
  if (definicion.tipo === "dinero") return dolares((valor ?? 0) / 100)
  if (valor === null || valor === undefined || valor === "") return "Sin definir"
  if (definicion.tipo === "opcion") return definicion.opciones[valor] ?? valor
  if (definicion.tipo === "fecha") return valor.split("-").reverse().join("/")
  if (definicion.tipo === "catalogo")
    return catalogos[definicion.catalogo].find(({ id }) => id === valor)?.name ?? "Sin definir"
  return String(valor)
}
