import { leerAjuste, preguntar, SOLICITUDES } from "../clientes.js"
import { cambiarEnlace, crearEnlace, marcarRecibido, pedidosNuevos, verPedidos } from "../hoteles.js"
import { porResponder, responderSolicitud, verSolicitudes } from "../solicitudes.js"
import { avisarAlHotel, quienesSuenan } from "../empuje.js"
import { clientesEsperando, marcarAtendido, verGmail } from "../espera.js"
import { problemas, semanaPasada } from "../manana.js"
import { fuentes, idiomaDe, prepararRespuesta, traducir } from "../responder.js"
import { numeroWhatsApp } from "../texto.js"
import { enCostaRica, fechaLegible } from "../tiempo.js"
import { aprobar, guardarPropuesta } from "./cambios.js"
import { Aviso } from "./catalogo.js"
import { cierre } from "./cuentas.js"
import { esDueno } from "./operacion.js"
import { esParque } from "../tours.js"
import { leerReservas } from "./reservas.js"
import { verSinAgendar } from "./historial.js"

/** Todo lo que espera a una persona: reservas por corregir, solicitudes sin registrar y la última semana. */
export async function verControl(env, catalogos, usuario, ahora) {
  const [filas, { results }, permiso, semana, grupos, gmail, sinAgendar, confirma] = await Promise.all([
    leerReservas(env, enCostaRica(ahora).fecha),
    env.DB.prepare(`${SOLICITUDES} ORDER BY c.recibido_en DESC LIMIT 30`).all(),
    leerAjuste(env, "responder_solo"),
    cierre(env, catalogos, semanaPasada(ahora)),
    clientesEsperando(env, ahora),
    verGmail(env),
    verSinAgendar(env, catalogos, ahora),
    leerAjuste(env, "confirmar_solo"),
  ])
  const de = await fuentes(env)
  const esperan = await Promise.all(
    grupos.map(async (todo) => {
      const { filas: suyas, ...grupo } = todo
      return {
        ...grupo, whatsapp: numeroWhatsApp(grupo.telefono), motivos: [...new Set(suyas.map(({ motivo, estado }) => (estado === "reservado" ? "Ya está en Epic. Falta confirmarle." : motivo)))],
        texto: suyas.map(({ asunto, cuerpo }) => `${asunto}\n${cuerpo}`).join("\n\n"),
        respuesta: await prepararRespuesta(env, todo, de, ahora),
      }
    }),
  )
  const enEspera = new Set(grupos.flatMap(({ ids }) => ids))
  const solicitudes =
    results.filter(({ id }) => !enEspera.has(id)).map((correo) => {
      const datos = JSON.parse(correo.datos ?? "null") ?? {}
      return {
        id: correo.id, recibido: correo.recibido_en, motivo: correo.motivo, texto: `${correo.asunto}\n${correo.cuerpo}`,
        cliente: datos.cliente ?? correo.asunto, tours: datos.tours ?? [], fecha: datos.fecha ?? null, personas: datos.personas ?? null, correo: datos.correo ?? null,
        preguntada: correo.enviada_en, respondida: correo.respondida_en, quien: correo.escribio, escrito: correo.en_espanol,
      }
    })
  return { problemas: problemas(catalogos, filas, ahora), esperan, gmail, solicitudes, sinAgendar, semana, solo: permiso?.valor === "si", confirma: confirma?.valor === "si", dueno: esDueno(env, usuario) }
}

const leerSolicitud = async (env, id) => {
  const correo = await env.DB.prepare(`${SOLICITUDES} AND c.id = ?`).bind(String(id)).first()
  if (!correo) throw new Aviso("Esa solicitud ya se atendió.")
  return correo
}

const leerTexto = (texto) => {
  const escrito = String(texto ?? "").trim()
  if (escrito.length < 20 || escrito.length > 4000) throw new Aviso("Escribe el mensaje para el cliente.")
  return escrito
}

/** El botón "Enviar", con el texto que la persona tiene en pantalla. */
export async function escribirCliente(env, catalogos, { id, texto, es }, usuario, ahora) {
  const grupo = (await clientesEsperando(env, ahora)).find(({ ids }) => ids.includes(String(id)))
  if (!grupo) throw new Aviso("A este cliente ya se le respondió.")
  const escrito = leerTexto(texto)
  const { idioma, tema, sinEntradas } = await prepararRespuesta(env, grupo, await fuentes(env), ahora) ?? {}
  if (sinEntradas) throw new Aviso("Primero di en Auditoría si hay entradas del parque.")
  if (!idioma) throw new Aviso("Este cliente no dejó un correo.")
  const problema = await preguntar(env, grupo.filas.at(-1), { texto: escrito, es: es ? leerTexto(es) : null, idioma, tema }, usuario, ahora)
  if (problema) throw new Aviso(problema)
  return verControl(env, catalogos, usuario, ahora)
}

/** Lo que la persona cambió en español, en el idioma del cliente. */
export async function traducirRespuesta(env, { id, es }, ahora) {
  const grupo = (await clientesEsperando(env, ahora)).find(({ ids }) => ids.includes(String(id)))
  if (!grupo) throw new Aviso("A este cliente ya se le respondió.")
  const texto = await traducir(env, leerTexto(es), idiomaDe(grupo.filas) === "es" ? "es" : "en")
  if (!texto) throw new Aviso("No pude traducirlo bien. Prueba otra vez o cambia el correo directamente.")
  return { texto }
}

/** "Ya le respondí": deja de sonar por ese cliente. */
export async function atenderCliente(env, catalogos, { id }, usuario, nombre, ahora) {
  const grupo = (await clientesEsperando(env, ahora)).find(({ ids }) => ids.includes(id))
  if (grupo) await marcarAtendido(env, grupo.ids, nombre, ahora, ahora)
  return verControl(env, catalogos, usuario, ahora)
}

export async function descartar(env, catalogos, { ids }, usuario, ahora) {
  const correos = await Promise.all((Array.isArray(ids) ? ids : []).slice(0, 30).map((id) => leerSolicitud(env, id)))
  for (const correo of correos) await env.DB.prepare("UPDATE agente_correos SET estado = 'descartado', motivo = ? WHERE id = ?").bind(`Atendida por ${usuario}.`, correo.id).run()
  return verControl(env, catalogos, usuario, ahora)
}

export async function ajustar(env, catalogos, { solo, confirma }, usuario, ahora) {
  if (!esDueno(env, usuario)) throw new Aviso("Solo el dueño puede cambiar esto.")
  await env.DB.prepare("INSERT OR REPLACE INTO agente_ajustes (clave, valor, usuario, cambiado_en) VALUES (?, ?, ?, ?)")
    .bind(confirma === undefined ? "responder_solo" : "confirmar_solo", (confirma ?? solo) ? "si" : "no", usuario, ahora)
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

/** Las entradas del parque se pueden agotar: esa aprobación es del dueño. */
function soloDueno(env, catalogos, fila, usuario) {
  if (esParque(catalogos.tour.find(({ id }) => id === fila.tour_id)) && !esDueno(env, usuario)) throw new Aviso("Es un tour de parque nacional. Solo el dueño lo aprueba, cuando sepa que hay entradas.")
}

/** "Aprobar" le avisa al hotel. "No se puede" además cancela la reserva, y se puede deshacer en Cambios guardados. */
export async function responderPedido(env, catalogos, { reserva, motivo }, usuario, nombre, ahora) {
  const fila = await env.DB.prepare("SELECT r.*, p.recibido_en FROM reservations r JOIN agente_pedidos p ON p.reserva_id = r.id WHERE r.id = ?").bind(String(reserva)).first()
  if (!fila) throw new Aviso("No encontré esa reserva.")
  const texto = typeof motivo === "string" ? motivo.trim().slice(0, 300) : null
  if (texto === null && !fila.recibido_en) soloDueno(env, catalogos, fila, usuario)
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
  const cambio = typeof cuerpo.motivo !== "string" && (await env.DB.prepare("SELECT r.tour_id FROM agente_solicitudes s JOIN reservations r ON r.id = s.reserva_id WHERE s.id = ? AND s.tipo = 'cambiar' AND json_extract(s.datos, '$.mensaje') IS NULL").bind(String(cuerpo.id)).first())
  if (cambio) soloDueno(env, catalogos, cambio, usuario)
  await responderSolicitud(env, cuerpo, usuario, nombre, ahora)
  return verHoteles(env, catalogos, usuario, ahora)
}

/** Lo que mandaron los hoteles y todavía espera respuesta. */
export const esperanRespuesta = async (env) => (await Promise.all([pedidosNuevos(env), porResponder(env)])).reduce((suma, n) => suma + n)
