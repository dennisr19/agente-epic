import { enviarCorreo, puedeAvisar } from "./avisos.js"
import { empujar, timbrar } from "./empuje.js"
import { abrirGmail, importarCorreos } from "./gmail.js"
import { enCostaRica, fechaLegible, momentoSalida } from "./tiempo.js"

const MINUTO = 60_000
const HORA = 60 * MINUTO
const DIA = 24 * HORA
/** Después de diez días sin respuesta ya no suena, pero sigue en Control. */
const VENTANA = 10 * DIA
const deNoche = (ahora) => {
  const { hora } = enCostaRica(ahora)
  return hora >= "21:00" || hora < "06:00"
}
const unicos = (valores) => [...new Set(valores.filter(Boolean))]

/** Lo que escribió con sus palabras, en español. Un formulario sin comentarios no dice nada más. */
const escritoDe = ({ asunto, cuerpo, datos }) =>
  datos.respuesta || !/^\s*new reservation/i.test(asunto) || /^(comments?|message|notes?|comentarios?|mensaje|notas?)\b/im.test(cuerpo) ? (datos.traduccion ?? datos.respuesta) : null

/** Los clientes a los que nadie de Epic les ha respondido, el que más espera primero. Varias solicitudes de una persona son un solo cliente. */
export async function clientesEsperando(env, ahora) {
  const { results } = await env.DB.prepare(
    `SELECT * FROM agente_correos WHERE estado IN ('revisar', 'reservado') AND atendido_en IS NULL AND recibido_en > ?
     AND (coalesce(json_extract(datos, '$.fecha'), '9999') >= ? OR json_extract(datos, '$.tipo') = 'respuesta') ORDER BY recibido_en`,
  )
    .bind(ahora - VENTANA, enCostaRica(ahora).fecha)
    .all()
  const grupos = new Map()
  for (const fila of results) {
    const datos = JSON.parse(fila.datos ?? "null") ?? {}
    const clave = datos.correo?.toLowerCase() || fila.id
    grupos.set(clave, [...(grupos.get(clave) ?? []), { ...fila, datos }])
  }
  return [...grupos].map(([clave, filas]) => {
    const dato = (campo) => filas.map(({ datos }) => datos[campo]).findLast(Boolean) ?? null
    return {
      id: filas.at(-1).id, ids: filas.map(({ id }) => id), filas, correo: clave.includes("@") ? clave : null,
      cliente: dato("cliente") ?? (clave.includes("@") ? clave : filas[0].asunto), telefono: dato("telefono"), hotel: dato("hotel"), personas: dato("personas"),
      tours: unicos(filas.flatMap(({ datos }) => datos.tours ?? [])), fechas: unicos(filas.flatMap(({ datos }) => datos.pedidos?.map(({ fecha }) => fecha) ?? [datos.fecha])).sort(),
      escribio: filas.map(escritoDe).findLast(Boolean) ?? null,
      desde: filas[0].recibido_en, avisos: Math.max(...filas.map(({ avisos }) => avisos)), sono: Math.max(...filas.map(({ sono_en }) => sono_en ?? 0)) || null,
      nuevo: filas.some(({ avisos }) => !avisos),
    }
  })
}

/** Lo escrito por un cliente ya no espera. Una respuesta suelta se cierra; una solicitud sin registrar sigue en su lista. */
export const marcarAtendido = (env, ids, quien, hasta, ahora) =>
  env.DB.prepare(
    `UPDATE agente_correos SET atendido_en = ?, atendido_por = ?, estado = iif(estado = 'revisar' AND json_extract(datos, '$.tipo') = 'respuesta', 'descartado', estado)
     WHERE id IN (SELECT value FROM json_each(?)) AND atendido_en IS NULL AND recibido_en <= ?`,
  )
    .bind(ahora, quien, JSON.stringify(ids), hasta)
    .run()

/** Si alguien de Epic le escribió a este cliente después de ese momento. */
export async function yaLeEscribieron(env, correo, desde) {
  const gmail = await abrirGmail(env)
  const { messages } = await gmail(`/messages?${new URLSearchParams({ q: `to:${correo} -in:drafts after:${Math.floor(desde / 1000)}`, maxResults: "1" })}`)
  return Boolean(messages?.length)
}

/** Busca en Gmail si alguien del equipo ya le escribió a cada cliente. Devuelve si encontró alguna respuesta. */
async function buscarRespuestas(env, grupos, ahora) {
  const conCorreo = grupos.filter(({ correo }) => /^[\w.+'-]+@[\w.-]+$/.test(correo ?? "")).slice(0, 12)
  if (!conCorreo.length || !env.GMAIL_REFRESH_TOKEN) return false
  const gmail = await abrirGmail(env)
  let hubo = false
  for (const { correo, desde, ids } of conCorreo) {
    const { messages } = await gmail(`/messages?${new URLSearchParams({ q: `to:${correo} -in:drafts after:${Math.floor(desde / 1000)}`, maxResults: "1" })}`)
    if (!messages?.length) continue
    const { internalDate } = await gmail(`/messages/${encodeURIComponent(messages[0].id)}?format=minimal`)
    await marcarAtendido(env, ids, "Correo de Epic", Number(internalDate) || ahora, ahora)
    hubo = true
  }
  return hubo
}

/** Al llegar, a los 15 minutos, 45 después, cada 2 horas y, desde el tercer día, una vez al día. */
const pausa = ({ avisos, desde }, ahora) => (avisos === 1 ? 15 * MINUTO : avisos === 2 ? 45 * MINUTO : ahora - desde < 2 * DIA ? 2 * HORA : DIA)
const leToca = (grupo, ahora) => !grupo.avisos || ahora - grupo.sono >= (grupo.nuevo ? 15 * MINUTO : pausa(grupo, ahora))
const lleva = (ms) => (ms < HORA ? `${Math.max(1, Math.round(ms / MINUTO))} min` : ms < 2 * DIA ? `${Math.floor(ms / HORA)} h` : `${Math.floor(ms / DIA)} días`)

/** Un solo mensaje con todos los que esperan, para que el teléfono no se llene. De noche espera a las 6 a. m., salvo que el tour sea en menos de 24 horas. */
export async function avisarClientes(env, ahora) {
  let grupos = await clientesEsperando(env, ahora)
  if (!grupos.some((grupo) => leToca(grupo, ahora))) return
  const pronto = ({ fechas }) => fechas.some((fecha) => momentoSalida(fecha, "12:00") - ahora < DIA)
  if (deNoche(ahora)) grupos = grupos.filter(pronto)
  try {
    if (await buscarRespuestas(env, grupos, ahora)) {
      const quedan = new Set((await clientesEsperando(env, ahora)).map(({ id }) => id))
      grupos = grupos.filter(({ id }) => quedan.has(id))
    }
  } catch (error) {
    // Sin Gmail no se sabe si ya le respondieron: es mejor avisar de más.
    console.error(JSON.stringify({ evento: "clientes:gmail", error: String(error) }))
  }
  const tocan = grupos.filter((grupo) => leToca(grupo, ahora))
  if (!tocan.length) return
  const nuevos = tocan.filter(({ avisos }) => !avisos)
  const uno = nuevos[0] ?? tocan[0]
  const otros = grupos.length - 1
  const varios = otros && nuevos.length !== 1
  await timbrar(env, {
    titulo: varios ? `${grupos.length} clientes esperan respuesta` : uno.avisos ? `${uno.cliente} sigue esperando` : `${uno.escribio ? "Te escribió" : "Cliente nuevo:"} ${uno.cliente}`,
    texto: varios
      ? `${grupos.map((grupo) => `${grupo.cliente}, hace ${lleva(ahora - grupo.desde)}`).join(". ")}.`
      : [
          [uno.tours.join(", "), uno.fechas.map(fechaLegible).join(" o "), uno.personas && `${uno.personas} pax`].filter(Boolean).join(", "),
          uno.escribio && `"${uno.escribio.replace(/\s+/g, " ").slice(0, 120)}"`,
          `Escribió hace ${lleva(ahora - uno.desde)}`, otros > 0 && `${otros === 1 ? "Otro cliente sigue" : `Otros ${otros} siguen`} esperando`,
        ].filter(Boolean).join(". ") + ".",
    url: `/asistente?control=${uno.id}`,
    etiqueta: "clientes",
  })
  await env.DB.prepare("UPDATE agente_correos SET sono_en = ?, avisos = avisos + 1 WHERE id IN (SELECT value FROM json_each(?))")
    .bind(ahora, JSON.stringify(grupos.flatMap(({ ids }) => ids)))
    .run()
}

export const verGmail = async (env) => {
  const fila = await env.DB.prepare("SELECT * FROM agente_tareas WHERE clave = 'gmail'").first()
  return { leido: fila?.hecho_en ?? null, falla: JSON.parse(fila?.detalle ?? "null") }
}
const anotarGmail = (env, leido, falla) =>
  env.DB.prepare("INSERT OR REPLACE INTO agente_tareas (clave, detalle, hecho_en) VALUES ('gmail', ?, ?)").bind(JSON.stringify(falla), leido).run()

/** Lee Gmail y, si deja de poder, le avisa al dueño: sin eso las solicitudes de la página se quedan sin ver. */
export async function leerGmail(env, ahora) {
  const { leido, falla } = await verGmail(env)
  try {
    await importarCorreos(env, ahora)
  } catch (error) {
    const desde = falla?.desde ?? ahora
    const toca = ahora - desde >= 15 * MINUTO && ahora - (falla?.avisada ?? 0) >= 6 * HORA && !deNoche(ahora)
    await anotarGmail(env, leido ?? 0, { desde, avisada: toca ? ahora : falla?.avisada })
    if (toca) {
      await timbrar(env, { titulo: "Epic no puede leer Gmail", texto: `Hace ${lleva(ahora - desde)} que no entran las solicitudes de la página. Revisa el correo a mano y vuelve a conectarlo.`, url: "/asistente?control", etiqueta: "gmail" })
      if (puedeAvisar(env))
        await enviarCorreo(env, { asunto: "Epic no puede leer Gmail", clave: `gmail-${ahora}`, html: `<p>Hace ${lleva(ahora - desde)} que no entran las solicitudes de la página. Mientras se vuelve a conectar, revisa el correo a mano.</p>` })
    }
    throw error
  }
  await anotarGmail(env, ahora, null)
  if (falla?.avisada) await empujar(env, { titulo: "Epic ya volvió a leer Gmail", texto: "Lo que llegó mientras tanto está entrando.", url: "/asistente?control", etiqueta: "gmail" })
}
