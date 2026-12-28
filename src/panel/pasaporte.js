import { simplificar } from "../texto.js"

const PESOS = [7, 3, 1]
const valorLetra = (letra) => (letra === "<" ? 0 : /\d/.test(letra) ? Number(letra) : letra.charCodeAt(0) - 55)
/** El dígito que cada pasaporte lleva para comprobar sus propios datos (norma OACI 9303). */
export const digitoControl = (texto) => String([...texto].reduce((suma, letra, i) => suma + valorLetra(letra) * PESOS[i % 3], 0) % 10)
const cuadraDigito = (texto, control) => /^[A-Z0-9<]+$/.test(texto) && digitoControl(texto) === control

const soloNumeros = (texto) => texto.replace(/[OQD]/g, "0").replace(/[IL]/g, "1").replace(/S/g, "5").replace(/B/g, "8")
const limpiarLinea = (linea) => String(linea ?? "").toUpperCase().replace(/[^A-Z0-9<]/g, "")

function fechaCorta(seis, hoy, pasada) {
  if (!/^\d{6}$/.test(seis)) return null
  const siglo = Number(hoy.slice(0, 2))
  let completa = `${siglo}${seis.slice(0, 2)}-${seis.slice(2, 4)}-${seis.slice(4)}`
  if (pasada && completa > hoy) completa = `${siglo - 1}${completa.slice(2)}`
  return esFechaReal(completa) ? completa : null
}
export const esFechaReal = (texto) =>
  /^\d{4}-\d{2}-\d{2}$/.test(texto ?? "") && new Date(`${texto}T00:00:00Z`).toJSON()?.slice(0, 10) === texto

/** Los datos de las dos líneas de abajo del pasaporte; cada uno, solo si su dígito cuadra. */
export function leerLineas(linea1, linea2, hoy) {
  const primera = limpiarLinea(linea1)
  const segunda = limpiarLinea(linea2)
  const [apellidos = "", nombres = ""] = primera.slice(5).split("<<").map((parte) => parte.replace(/</g, " ").trim())
  const nacimiento = soloNumeros(segunda.slice(13, 19))
  const vence = soloNumeros(segunda.slice(21, 27))
  const numero = segunda.slice(0, 9)
  return {
    nombre: `${nombres} ${apellidos}`.trim(),
    control: soloNumeros(segunda.slice(9, 10)),
    numero: segunda.length >= 28 && cuadraDigito(numero, soloNumeros(segunda[9])) ? numero.replace(/<+$/, "") : null,
    nacionalidad: /^[A-Z]{1,3}<*$/.test(segunda.slice(10, 13)) ? segunda.slice(10, 13).replace(/</g, "") : null,
    nacimiento: cuadraDigito(nacimiento, soloNumeros(segunda.slice(19, 20))) ? fechaCorta(nacimiento, hoy, true) : null,
    vence: cuadraDigito(vence, soloNumeros(segunda.slice(27, 28))) ? fechaCorta(vence, hoy, false) : null,
  }
}

const textoLeido = (dato, limite) => (typeof dato === "string" && !/^\s*null\s*$/i.test(dato) ? dato.replace(/\s+/g, " ").trim().slice(0, limite) : "")

/** Une lo impreso con las líneas de abajo, y dice qué hay que mirar en la foto. */
export function reunirPasaporte(leido, hoy, dia) {
  const lineas = leerLineas(leido.mrz1, leido.mrz2, hoy)
  const impreso = textoLeido(leido.numero, 20).toUpperCase().replace(/[^A-Z0-9]/g, "")
  const comprobado = lineas.numero ?? (impreso && impreso.length <= 9 && digitoControl(impreso.padEnd(9, "<")) === lineas.control ? impreso : null)
  const nombre = `${textoLeido(leido.nombres, 80)} ${textoLeido(leido.apellidos, 80)}`.trim()
  const nacimiento = lineas.nacimiento ?? (esFechaReal(leido.nacimiento) ? leido.nacimiento : null)
  const vence = lineas.vence ?? (esFechaReal(leido.vence) ? leido.vence : null)

  const avisos = []
  if (!comprobado) avisos.push(impreso ? "No pude comprobar el número. Compáralo con el pasaporte." : "No pude leer el número. Escríbelo.")
  // La línea de abajo no lleva tildes y corta los nombres largos.
  const letras = (uno) => simplificar(uno).replace(/ /g, "")
  if (!nombre && !lineas.nombre) avisos.push("No pude leer el nombre. Escríbelo.")
  else if (nombre && lineas.nombre && letras(nombre) !== letras(lineas.nombre)) avisos.push("Compara el nombre con el pasaporte.")
  if (!lineas.nacimiento) avisos.push(nacimiento ? "Compara la fecha de nacimiento con el pasaporte." : "No pude leer la fecha de nacimiento.")
  if (vence && vence < dia) avisos.push("Este pasaporte estará vencido el día del tour.")

  return {
    nombre: nombre || lineas.nombre,
    pasaporte: comprobado ?? impreso,
    nacionalidad: lineas.nacionalidad ?? (textoLeido(leido.nacionalidad, 3).toUpperCase() || null),
    nacimiento,
    avisos,
  }
}
