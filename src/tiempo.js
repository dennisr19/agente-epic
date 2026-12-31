// Costa Rica mantiene UTC-06:00 todo el año.
const DESFASE = 6 * 60 * 60 * 1000

/** Fecha `AAAA-MM-DD` y hora `HH:MM` en Costa Rica. */
export function enCostaRica(ahora) {
  const texto = new Date(ahora - DESFASE).toISOString()
  return { fecha: texto.slice(0, 10), hora: texto.slice(11, 16) }
}

export function sumarDias(fecha, dias) {
  return new Date(Date.parse(`${fecha}T00:00:00Z`) + dias * 86_400_000).toISOString().slice(0, 10)
}

/** 0 es domingo, 2 es martes. */
export const diaDeSemana = (fecha) => new Date(`${fecha}T12:00:00Z`).getUTCDay()

/** Momento de la salida, o `null` si la fecha o la hora no existen. */
export function momentoSalida(fecha, hora) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) return null
  const momento = Date.parse(`${fecha}T${hora}:00-06:00`)
  if (!Number.isFinite(momento) || enCostaRica(momento).fecha !== fecha) return null
  return momento
}

export const fechaLegible = (fecha) => fecha.split("-").reverse().join("/")
