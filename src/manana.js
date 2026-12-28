import { enviarCorreo, puedeAvisar } from "./avisos.js"
import { chocaCon } from "./panel/cambios.js"
import { cargarCatalogos } from "./panel/catalogo.js"
import { cierre } from "./panel/cuentas.js"
import { leerReservas, nombreDe, sinAsignar } from "./panel/reservas.js"
import { escaparHtml, simplificar } from "./texto.js"
import { enCostaRica, fechaLegible, sumarDias } from "./tiempo.js"

const HORA_MANANA = "07:00"
/** Una reserva casi a un año suele ser un año mal escrito. */
const DIAS_LEJOS = 300

/** Lo que está mal en las reservas próximas, con lo que se le pediría al chat para corregirlo. */
export function problemas(catalogos, reservas, ahora) {
  const { fecha: hoy, hora } = enCostaRica(ahora)
  const filas = reservas.filter(({ status, date }) => status === "confirmed" && date >= hoy)
  return filas.flatMap((fila) => {
    if (fila.date === hoy && fila.time && fila.time < hora) return []
    const tour = nombreDe(catalogos, "tour", fila.tour_id)
    const guia = !sinAsignar(catalogos, "guia", fila.guide_id) && fila.guide_id
    const choque = guia && chocaCon(filas, fila, guia)
    const igual = filas.find((otra) =>
      otra.id < fila.id && otra.date === fila.date && otra.tour_id === fila.tour_id && simplificar(otra.customer_name) === simplificar(fila.customer_name))
    const tarde = fila.time && `${String(Number(fila.time.slice(0, 2)) + 12).padStart(2, "0")}${fila.time.slice(2)}`
    return [
      !tour && ["tour", "No tiene tour.", `Cambia el tour de ${fila.code} a `],
      !fila.time && ["hora", "No tiene hora.", `Cambia la hora de ${fila.code} a `],
      fila.time && fila.time < "12:00" && /noct/i.test(tour ?? "") &&
        ["noche", `Es un tour nocturno y está a las ${fila.time}. Seguramente es a las ${tarde}.`, `Cambia la hora de ${fila.code} a las ${tarde}`],
      !fila.net_rate_cents && ["tarifa", "No tiene tarifa.", `La tarifa de ${fila.code} es de $`],
      choque && ["choque", `${nombreDe(catalogos, "guia", guia)} tiene otra salida ese día a las ${choque.time} (${choque.code}).`, `Cambia el guía de ${fila.code} a `],
      igual && ["repetida", `Parece repetida con ${igual.code}.`, `Cancela la reserva ${fila.code}`],
      fila.date > sumarDias(hoy, DIAS_LEJOS) && ["lejos", "Falta casi un año. Revisa que el año esté bien.", `Cambia la fecha de ${fila.code} a `],
      !guia && fila.date <= sumarDias(hoy, 2) && ["guia", "Sale pronto y no tiene guía.", `Asigna a ${fila.code} el guía `],
    ].filter(Boolean).map(([tipo, texto, pedir]) => ({
      clave: `${fila.id}:${tipo}`, codigo: fila.code, fecha: fila.date, hora: fila.time, cliente: fila.customer_name, tour: tour ?? "Sin tour", texto, pedir,
    }))
  })
}

const leerTarea = (env, clave) => env.DB.prepare("SELECT * FROM agente_tareas WHERE clave = ?").bind(clave).first()
const anotarTarea = (env, clave, detalle, ahora) =>
  env.DB.prepare("INSERT OR REPLACE INTO agente_tareas (clave, detalle, hecho_en) VALUES (?, ?, ?)").bind(clave, detalle, ahora).run()

const boton = (env, texto) => `<p><a href="${escaparHtml(env.PANEL)}?control"><b>${texto}</b></a></p>`

/** Cada mañana, solo si apareció algo nuevo o si hay algo mal en lo que sale hoy o mañana. */
export async function avisarErrores(env, ahora) {
  if (!puedeAvisar(env)) return
  const { fecha: hoy, hora } = enCostaRica(ahora)
  const anterior = await leerTarea(env, "errores")
  if (hora < HORA_MANANA || (anterior && enCostaRica(anterior.hecho_en).fecha === hoy)) return
  const lista = problemas(await cargarCatalogos(env), await leerReservas(env, hoy), ahora)
  const avisadas = new Set(JSON.parse(anterior?.detalle ?? "[]"))
  if (lista.some(({ clave, fecha }) => !avisadas.has(clave) || fecha <= sumarDias(hoy, 1))) {
    const reservas = new Set(lista.map(({ codigo }) => codigo)).size
    await enviarCorreo(env, {
      asunto: `Por corregir en Epic: ${reservas} ${reservas === 1 ? "reserva" : "reservas"}`,
      clave: `errores-${hoy}`,
      html: [
        `<ul>${lista.map(({ codigo, fecha, hora: salida, cliente, tour, texto, clave }) =>
          `<li>${avisadas.has(clave) ? "" : "<b>Nuevo.</b> "}<b>${escaparHtml(codigo)}</b>, ${fechaLegible(fecha)} ${salida ?? ""}, ${escaparHtml(cliente)}, ${escaparHtml(tour)}. ${escaparHtml(texto)}</li>`).join("")}</ul>`,
        boton(env, "Corregirlas en Epic"),
      ].join(""),
    })
  }
  await anotarTarea(env, "errores", JSON.stringify(lista.map(({ clave }) => clave)), ahora)
}

/** Lunes a domingo de la semana que ya terminó. */
export function semanaPasada(ahora) {
  const { fecha: hoy } = enCostaRica(ahora)
  const lunes = sumarDias(hoy, -((new Date(`${hoy}T12:00:00Z`).getUTCDay() + 6) % 7))
  return { desde: sumarDias(lunes, -7), hasta: sumarDias(lunes, -1) }
}

/** El lunes por la mañana, las cuentas de la semana anterior. */
export async function cerrarSemana(env, ahora) {
  if (!puedeAvisar(env)) return
  const semana = semanaPasada(ahora)
  if (enCostaRica(ahora).hora < HORA_MANANA || (await leerTarea(env, "semana"))?.detalle === semana.desde) return
  const { texto, datos, tabla } = await cierre(env, await cargarCatalogos(env), semana)
  const celdas = (fila, tipo) => `<tr>${fila.map((valor) => `<${tipo} align="left" style="padding:4px 14px 4px 0">${escaparHtml(valor)}</${tipo}>`).join("")}</tr>`
  await enviarCorreo(env, {
    asunto: `Cierre de la semana del ${fechaLegible(semana.desde)} al ${fechaLegible(semana.hasta)}`,
    clave: `semana-${semana.desde}`,
    html: [
      `<table>${datos.map((fila) => celdas(fila, "td")).join("")}</table>`,
      `<p>${escaparHtml(texto)}</p>`,
      tabla ? `<table>${celdas(tabla.columnas, "th")}${tabla.filas.map((fila) => celdas(fila, "td")).join("")}</table>` : "",
      boton(env, "Abrir el agente"),
    ].join(""),
  })
  await anotarTarea(env, "semana", semana.desde, ahora)
}
