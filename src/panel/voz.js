import { enCostaRica, sumarDias } from "../tiempo.js"
import { Aviso } from "./catalogo.js"
import { leerReservas } from "./reservas.js"

const MODELO_VOZ = "@cf/openai/whisper-large-v3-turbo"

/** Los nombres que probablemente se van a decir: ayudan a escribirlos bien. El modelo solo mira unas 200 palabras. */
async function vocabulario(env, catalogos, ahora) {
  const { fecha } = enCostaRica(ahora)
  const clientes = (await leerReservas(env, fecha, sumarDias(fecha, 4))).filter(({ status }) => status !== "cancelled").map(({ customer_name }) => customer_name)
  const activos = (tipo) => catalogos[tipo].filter(({ active }) => active).map(({ name }) => name)
  return `Pasa a Lisa para el viernes a las 7:30. Asigna a César a la salida de mañana. ${[...new Set([...clientes, ...activos("hotel"), ...activos("guia"), ...activos("tour")])].join(", ").slice(0, 750)}.`
}

/** Pasa a texto lo que dijo la persona. El audio no se guarda. */
export async function escuchar(env, catalogos, { audio }, ahora) {
  if (typeof audio !== "string" || audio.length < 2000 || audio.length > 4_000_000 || !/^UklGR[A-Za-z0-9+/=]+$/.test(audio)) throw new Aviso("No se grabó nada. Inténtalo otra vez.")
  let salida
  try {
    salida = await env.AI.run(MODELO_VOZ, { audio, language: "es", vad_filter: true, condition_on_previous_text: false, initial_prompt: await vocabulario(env, catalogos, ahora) })
  } catch (error) {
    console.error(JSON.stringify({ evento: "voz:falla", error: String(error).slice(0, 300) }))
    throw new Aviso("No pude escuchar el audio. Inténtalo otra vez en un momento.")
  }
  const texto = salida?.text?.trim()
  if (!texto || !/\p{L}{2}/u.test(texto)) throw new Aviso("No te escuché bien. Acércate al teléfono e inténtalo otra vez.")
  return { texto: texto.slice(0, 2000) }
}
