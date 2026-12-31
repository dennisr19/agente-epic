import { leerAjuste, porPreguntar, preguntar, redactar, SOLICITUDES, tourDe } from "../clientes.js"
import { cambiarEnlace, crearEnlace, marcarRecibido, pedidosNuevos, verPedidos } from "../hoteles.js"
import { porResponder, responderSolicitud, verSolicitudes } from "../solicitudes.js"
import { avisarAlHotel, quienesSuenan } from "../empuje.js"
import { clientesEsperando, marcarAtendido, verGmail } from "../espera.js"
import { problemas, semanaPasada } from "../manana.js"
import { numeroWhatsApp } from "../texto.js"
import { enCostaRica, fechaLegible } from "../tiempo.js"
import { aprobar, guardarPropuesta } from "./cambios.js"
import { Aviso } from "./catalogo.js"
import { cierre } from "./cuentas.js"
import { esDueno } from "./operacion.js"
import { leerReservas } from "./reservas.js"

/** Todo lo que espera a una persona: reservas por corregir, solicitudes sin registrar y la última semana. */
export async function verControl(env, catalogos, usuario, ahora) {
  const [filas, { results }, permiso, semana, grupos, gmail] = await Promise.all([
    leerReservas(env, enCostaRica(ahora).fecha),
    env.DB.prepare(`${SOLICITUDES} ORDER BY c.recibido_en DESC LIMIT 30`).all(),
    leerAjuste(env, "preguntar_solo"),
    cierre(env, catalogos, semanaPasada(ahora)),
    clientesEsperando(env, ahora),
    verGmail(env),
  ])
  const esperan = await Promise.all(
    grupos.map(async ({ filas: suyas, ...grupo }) => {
      const correo = suyas.findLast((fila) => !fila.enviada_en && porPreguntar({ ...fila, datos: JSON.stringify(fila.datos) }, ahora))
      const cruda = correo && { ...correo, datos: JSON.stringify(correo.datos) }
      return {
        ...grupo, whatsapp: numeroWhatsApp(grupo.telefono), motivos: [...new Set(suyas.map(({ motivo, estado }) => (estado === "reservado" ? "Ya está en Epic. Falta confirmarle." : motivo)))],
        texto: suyas.map(({ asunto, cuerpo }) => `${asunto}\n${cuerpo}`).join("\n\n"),
        pregunta: cruda ? { id: correo.id, texto: (await redactar(env, cruda, porPreguntar(cruda, ahora), await tourDe(env, cruda))).texto } : null,
      }
    }),
  )
  const enEspera = new Set(grupos.flatMap(({ ids }) => ids))
  const solicitudes = await Promise.all(
    results.filter(({ id }) => !enEspera.has(id)).map(async (correo) => {
      const datos = JSON.parse(correo.datos ?? "null") ?? {}
      const faltan = correo.enviada_en ? null : porPreguntar(correo, ahora)
      return {
        id: correo.id, recibido: correo.recibido_en, motivo: correo.motivo, texto: `${correo.asunto}\n${correo.cuerpo}`,
        cliente: datos.cliente ?? correo.asunto, tours: datos.tours ?? [], fecha: datos.fecha ?? null, personas: datos.personas ?? null, correo: datos.correo ?? null,
        preguntada: correo.enviada_en, respondida: correo.respondida_en,
        pregunta: faltan ? (await redactar(env, correo, faltan, await tourDe(env, correo))).texto : null,
      }
    }),
  )
  return { problemas: problemas(catalogos, filas, ahora), esperan, gmail, solicitudes, semana, solo: permiso?.valor === "si", dueno: esDueno(env, usuario) }
}

const leerSolicitud = async (env, id) => {
  const correo = await env.DB.prepare(`${SOLICITUDES} AND c.id = ?`).bind(String(id)).first()
  if (!correo) throw new Aviso("Esa solicitud ya se atendió.")
  return correo
}

/** El botón "Preguntar al cliente", con el texto que la persona tiene en pantalla. */
export async function escribirCliente(env, catalogos, { id, texto }, usuario, ahora) {
  const correo = await leerSolicitud(env, id)
  const faltan = porPreguntar(correo, ahora)
  if (!faltan) throw new Aviso("A esta solicitud no se le puede preguntar por correo.")
  const escrito = String(texto ?? "").trim()
  if (escrito.length < 20 || escrito.length > 3000) throw new Aviso("Escribe el mensaje para el cliente.")
  const { idioma } = await redactar(env, correo, faltan, null)
  const problema = await preguntar(env, correo, escrito, idioma, usuario, ahora)
  if (problema) throw new Aviso(problema)
  return verControl(env, catalogos, usuario, ahora)
}

/** "Ya le respondí": deja de sonar por ese cliente. */
export async function atenderCliente(env, catalogos, { id }, usuario, nombre, ahora) {
  const grupo = (await clientesEsperando(env, ahora)).find(({ ids }) => ids.includes(id))
  if (grupo) await marcarAtendido(env, grupo.ids, nombre, ahora, ahora)
  return verControl(env, catalogos, usuario, ahora)
}

export async function descartar(env, catalogos, { id }, usuario, ahora) {
  const correo = await leerSolicitud(env, id)
  await env.DB.prepare("UPDATE agente_correos SET estado = 'descartado', motivo = ? WHERE id = ?").bind(`Atendida por ${usuario}.`, correo.id).run()
  return verControl(env, catalogos, usuario, ahora)
}

export async function ajustar(env, catalogos, { solo }, usuario, ahora) {
  if (!esDueno(env, usuario)) throw new Aviso("Solo el dueño puede cambiar esto.")
  await env.DB.prepare("INSERT OR REPLACE INTO agente_ajustes (clave, valor, usuario, cambiado_en) VALUES ('preguntar_solo', ?, ?, ?)")
    .bind(solo ? "si" : "no", usuario, ahora)
    .run()
  return verControl(env, catalogos, usuario, ahora)
}

/** El agente que más reservas trae de cada hotel, para proponerlo al crear su enlace. */
const agenteHabitual = async (env) =>
  Object.fromEntries((await env.DB.prepare(
    `SELECT hotel_id, agent_id, max(veces) FROM (SELECT hotel_id, agent_id, count(*) AS veces FROM reservations
     WHERE organization_id = ? AND hotel_id IS NOT NULL AND agent_id IS NOT NULL AND status <> 'cancelled' GROUP BY hotel_id, agent_id) GROUP BY hotel_id`,
  ).bind(env.ORGANIZACION_ID).all()).results.map(({ hotel_id, agent_id }) => [hotel_id, agent_id]))

export async function verHoteles(env, catalogos, usuario, ahora = Date.now()) {
  const activos = (tipo) => catalogos[tipo].filter(({ active }) => active).map(({ id, name }) => ({ id, nombre: name }))
  const [datos, habitual, solicitudes, suenan] = await Promise.all([verPedidos(env), agenteHabitual(env), verSolicitudes(env, catalogos, ahora), quienesSuenan(env)])
  return { ...datos, solicitudes, suenan, dueno: esDueno(env, usuario), hoteles: activos("hotel").map((hotel) => ({ ...hotel, agente: habitual[hotel.id] ?? "" })), agentes: activos("agente") }
}

export async function administrarEnlace(env, catalogos, cuerpo, usuario, ahora) {
  if (!esDueno(env, usuario)) throw new Aviso("Solo el dueño crea o apaga los enlaces de los hoteles.")
  await (cuerpo.codigo ? cambiarEnlace(env, cuerpo) : crearEnlace(env, catalogos, cuerpo, usuario, ahora))
  return verHoteles(env, catalogos, usuario)
}

/** "Aprobar" le avisa al hotel. "No se puede" además cancela la reserva, y se puede deshacer en Cambios guardados. */
export async function responderPedido(env, catalogos, { reserva, motivo }, usuario, nombre, ahora) {
  const fila = await env.DB.prepare("SELECT r.*, p.recibido_en FROM reservations r JOIN agente_pedidos p ON p.reserva_id = r.id WHERE r.id = ?").bind(String(reserva)).first()
  if (!fila) throw new Aviso("No encontré esa reserva.")
  const texto = typeof motivo === "string" ? motivo.trim().slice(0, 300) : null
  if (texto !== null) {
    if (!texto) throw new Aviso("Escribe el motivo, para que el hotel sepa qué decirle al huésped.")
    if (fila.status !== "cancelled") {
      const { id } = await guardarPropuesta(env, [{
        tipo: "cambiar", tabla: "reservations", id: fila.id, antes: { status: fila.status }, despues: { status: "cancelled" }, avisos: [],
        titulo: `${fila.code}, ${fila.customer_name}`, lineas: [{ campo: "Estado", antes: "Confirmada", despues: "Cancelada" }],
      }], usuario, ahora)
      await aprobar(env, { id }, usuario, ahora)
    }
  }
  await marcarRecibido(env, fila.id, nombre, texto, ahora)
  // Dos toques seguidos no le suenan dos veces a la recepción.
  if (texto !== null || (!fila.recibido_en && fila.status !== "cancelled"))
    await avisarAlHotel(env, fila, {
      titulo: texto === null ? "Reserva aprobada" : "Epic no puede tomar la reserva",
      texto: `${fila.customer_name}, ${fila.people} pax, ${fechaLegible(fila.date)}${fila.time ? `, ${fila.time}` : ""}.${texto === null ? "" : ` ${texto}`}`,
      etiqueta: fila.id,
    })
  return verHoteles(env, catalogos, usuario)
}

/** Aceptar aplica el cambio en Epic, y se puede deshacer en Cambios guardados. Rechazar solo le responde al hotel. */
export async function resolverSolicitud(env, catalogos, cuerpo, usuario, nombre, ahora) {
  await responderSolicitud(env, cuerpo, usuario, nombre, ahora)
  return verHoteles(env, catalogos, usuario, ahora)
}

/** Lo que mandaron los hoteles y todavía espera respuesta. */
export const esperanRespuesta = async (env) => (await Promise.all([pedidosNuevos(env), porResponder(env)])).reduce((suma, n) => suma + n)
