const entidades = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }

/** El texto de un correo HTML, con un salto por bloque para no pegar etiquetas y valores. */
export function textoDeHtml(html) {
  return html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6]|table)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d{1,6});/g, (_, codigo) => String.fromCodePoint(Math.min(Number(codigo), 0x10ffff)))
    .replace(/&([a-z]+);/gi, (igual, nombre) => entidades[nombre.toLowerCase()] ?? igual)
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n\s*/g, "\n")
    .trim()
}

/** Las tarjetas y los pasaportes no llegan a la IA ni se guardan en Epic. */
export const sinDocumentos = (valor) =>
  String(valor ?? "")
    .replace(/(?<![\d+])(?:\d[ -]?){12,18}\d(?!\d)/g, "[tarjeta oculta]")
    .replace(/\b(cvv|cvc|exp(?:iry)?|vence)\b\W{0,3}\d[\d/-]*/gi, "$1 [oculto]")
    .replace(/\b(pass?port|pasaporte)\b((?:\s+(?:is|es|number|no|n[uú]mero))*\W{0,4})(?=\w*\d)[a-z0-9]{5,}/gi, "$1$2[oculto]")

export const escaparHtml = (valor) =>
  String(valor).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/** Para comparar nombres sin que importen tildes, mayúsculas ni signos. */
export const simplificar = (valor) =>
  valor
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase()

/** Solo dígitos con código de país. Ocho dígitos se toman como un número de Costa Rica. */
export function numeroWhatsApp(valor) {
  const digitos = (valor ?? "").replace(/[\s()-]/g, "")
  const local = digitos.replace(/^\+?506(?=\d{8}$)/, "")
  if (/^[2-8]\d{7}$/.test(local)) return `506${local}`
  // Un cliente de Estados Unidos o Canadá suele escribir el 1 sin el signo.
  if (/^1[2-9]\d{9}$/.test(digitos)) return digitos
  if (!digitos.startsWith("+506") && /^\+[1-9]\d{7,14}$/.test(digitos)) return digitos.slice(1)
  return null
}
