import { simplificar } from "../texto.js"

/** Los catálogos de Epic: su tabla, cómo se llaman y qué datos se pueden cambiar. */
export const CATALOGOS = {
  tour: {
    tabla: "tours",
    prefijo: "tours",
    nombre: "tour",
    campos: {
      nombre: { col: "name", tipo: "texto", max: 160, obligatorio: true },
      descripcion: { col: "description", tipo: "texto", max: 500 },
      precio: { col: "price_cents", tipo: "dinero" },
      tipo: { col: "kind", tipo: "opcion", opciones: { nature: "Naturaleza", mountain: "Montaña", water: "Agua", city: "Ciudad" } },
      alimentacion: { col: "includes_meals", tipo: "si_no" },
      activo: { col: "active", tipo: "si_no" },
    },
  },
  guia: {
    tabla: "guides",
    prefijo: "guides",
    nombre: "guía",
    campos: {
      nombre: { col: "name", tipo: "texto", max: 160, obligatorio: true },
      telefono: { col: "phone", tipo: "texto", max: 60 },
      correo: { col: "email", tipo: "correo" },
      activo: { col: "active", tipo: "si_no" },
    },
  },
  chofer: {
    tabla: "drivers",
    prefijo: "drivers",
    nombre: "chofer",
    campos: {
      nombre: { col: "name", tipo: "texto", max: 160, obligatorio: true },
      telefono: { col: "phone", tipo: "texto", max: 60 },
      licencia: { col: "license", tipo: "texto", max: 80 },
      activo: { col: "active", tipo: "si_no" },
    },
  },
  hotel: {
    tabla: "hotels",
    prefijo: "hotels",
    nombre: "hotel",
    campos: {
      nombre: { col: "name", tipo: "texto", max: 160, obligatorio: true },
      telefono: { col: "phone", tipo: "texto", max: 60 },
      direccion: { col: "address", tipo: "texto", max: 300 },
      correo: { col: "email", tipo: "correo" },
      activo: { col: "active", tipo: "si_no" },
    },
  },
  agente: {
    tabla: "agents",
    prefijo: "agents",
    nombre: "agente",
    campos: {
      nombre: { col: "name", tipo: "texto", max: 160, obligatorio: true },
      telefono: { col: "phone", tipo: "texto", max: 60 },
      empresa: { col: "company", tipo: "texto", max: 160 },
      correo: { col: "email", tipo: "correo" },
      activo: { col: "active", tipo: "si_no" },
    },
  },
  comida: {
    tabla: "meal_options",
    prefijo: "meals",
    nombre: "opción de alimentación",
    campos: {
      nombre: { col: "name", tipo: "texto", max: 160, obligatorio: true },
      activo: { col: "active", tipo: "si_no" },
    },
  },
}

/** Lo que se le puede decir al usuario tal cual: falta un dato, hay varios parecidos, no existe. */
export class Aviso extends Error {
  constructor(mensaje, opciones = []) {
    super(mensaje)
    this.opciones = opciones
  }
}

export async function cargarCatalogos(env) {
  const tipos = Object.keys(CATALOGOS)
  const listas = await Promise.all(
    tipos.map((tipo) =>
      env.DB.prepare(`SELECT * FROM ${CATALOGOS[tipo].tabla} WHERE organization_id = ? ORDER BY name`)
        .bind(env.ORGANIZACION_ID)
        .all(),
    ),
  )
  return Object.fromEntries(tipos.map((tipo, indice) => [tipo, listas[indice].results]))
}

/** Los que tienen todas las palabras escritas. Un nombre idéntico gana a los parecidos. */
export function parecidos(filas, texto) {
  const clave = simplificar(texto)
  if (!clave) return []
  const iguales = filas.filter(({ name }) => simplificar(name) === clave)
  if (iguales.length) return iguales
  const palabras = clave.split(" ")
  return filas.filter(({ name }) => {
    const nombre = ` ${simplificar(name)} `
    return palabras.every((palabra) => nombre.includes(` ${palabra}`))
  })
}

export function resolver(catalogos, tipo, texto, { inactivos = false } = {}) {
  const { nombre } = CATALOGOS[tipo]
  const filas = catalogos[tipo].filter(({ active }) => inactivos || active)
  const hallados = parecidos(filas, texto)
  if (hallados.length === 1) return hallados[0]
  // "César" es la persona, no los equipos donde también sale su nombre.
  const personas = hallados.filter(({ name }) => !name.includes("&"))
  if (personas.length === 1 && !texto.includes("&")) return personas[0]
  if (!hallados.length) throw new Aviso(`No encontré ningún ${nombre} llamado "${texto}" en Epic.`)
  throw new Aviso(
    `Hay varios con el nombre "${texto}". ¿Cuál es?`,
    hallados.slice(0, 8).map(({ name }) => name),
  )
}
