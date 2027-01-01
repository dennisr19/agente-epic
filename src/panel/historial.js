import { crear, FALTAN_ENTRADAS, repetida } from "../registro.js"
import { pedidosDe } from "../responder.js"
import { enCostaRica, fechaLegible, momentoSalida } from "../tiempo.js"
import { delCatalogo, esParque, estaCerrado } from "../tours.js"
import { aprobar, guardarPropuesta } from "./cambios.js"
import { Aviso } from "./catalogo.js"
import { anotar } from "./ingresadas.js"
import { esDueno } from "./operacion.js"

const VENTANA = 90 * 86_400_000
const activos = (filas) => filas.filter(({ active }) => active)
const conDatos = (fila) => ({ ...fila, datos: JSON.parse(fila.datos ?? "null") ?? {} })

/** Las solicitudes sin registrar, juntas por cliente, el que escribió de último primero. */
function porCliente(filas) {
  const grupos = new Map()
  for (const fila of filas) {
    const clave = fila.datos.correo?.toLowerCase() || fila.id
    grupos.set(clave, [...(grupos.get(clave) ?? []), fila])
  }
  return [...grupos.values()].sort((a, b) => b.at(-1).recibido_en - a.at(-1).recibido_en)
}

/** Por qué no entró, en palabras de la persona que lo va a resolver. */
function porque(uno, cerrado, igual, hoy) {
  if (igual) return `Ya existe la reserva ${igual.code} de ${igual.customer_name}.`
  if (uno.fecha && uno.fecha < hoy) return "La fecha ya pasó."
  if (cerrado) return "El parque cierra los martes."
  const falta = [[uno.tour, "el tour"], [uno.fecha, "la fecha"], [uno.hora, "la hora"], [uno.personas, "cuántas personas van"]].flatMap(([valor, nombre]) => (valor ? [] : [nombre]))
  return falta.length ? `Falta ${falta.join(", ").replace(/, ([^,]+)$/, " y $1")}.` : null
}

async function sinAgendar(env, catalogos, filas, ahora) {
  const { fecha: hoy } = enCostaRica(ahora)
  const tours = activos(catalogos.tour)
  return Promise.all(porCliente(filas).map(async (suyas) => {
    const dato = (campo) => suyas.map(({ datos }) => datos[campo]).findLast(Boolean) ?? null
    const pedidos = await Promise.all(pedidosDe(suyas, tours).map(async (uno) => {
      const igual = uno.tour && uno.fecha && (await repetida(env, { fecha: uno.fecha, cliente: dato("cliente"), correo: dato("correo"), telefono: dato("telefono"), personas: uno.personas }, uno.tour))
      return {
        tour: uno.tour?.id ?? null, nombre: uno.tour?.name ?? uno.escrito, fecha: uno.fecha ?? null, hora: uno.hora ?? null, personas: uno.personas ?? null,
        motivo: porque(uno, estaCerrado(uno.tour, uno.fecha), igual, hoy), hecha: igual?.code ?? null, pasada: Boolean(uno.fecha && uno.fecha < hoy),
      }
    }))
    const ultima = suyas.at(-1)
    return {
      id: ultima.id, ids: suyas.map(({ id }) => id), cliente: dato("cliente") ?? dato("correo") ?? ultima.asunto, hotel: dato("hotel"), pagado: dato("pagado"), recibido: ultima.recibido_en,
      // Lo que ya dice cada tour no se repite.
      motivo: /^(Falta:|Pide varios tours|El cliente escribió otra vez|El parque cierra|La salida ya pasó)/.test(ultima.motivo ?? "") ? null : ultima.motivo,
      pedidos, abierta: pedidos.length ? pedidos.some(({ hecha, pasada }) => !hecha && !pasada) : true,
    }
  }))
}

/** Los clientes a los que les falta un dato, con lo que pidieron. Cada uno se puede agendar a mano. */
export async function verSinAgendar(env, catalogos, ahora) {
  const { results } = await env.DB.prepare("SELECT * FROM agente_correos WHERE estado = 'revisar' AND recibido_en > ? ORDER BY recibido_en").bind(ahora - VENTANA).all()
  return { clientes: await sinAgendar(env, catalogos, results.map(conDatos), ahora), tours: activos(catalogos.tour).map(({ id, name }) => ({ id, nombre: name })) }
}

const LINEAS = 200
/** Una línea por reserva que entró por la página o por el enlace de un hotel: cuántos van, qué tour, de dónde viene y a qué hora se agregó. */
export async function verAuditoria(env, catalogos, usuario) {
  const [correos, pedidos, cupos, eliminadas] = await env.DB.batch([
    env.DB.prepare(`SELECT c.id AS correo, c.procesado_en AS cuando, v.value AS reserva, json_extract(c.datos, '$.agendada_por') AS por FROM agente_correos c, json_each(c.datos, '$.reservas') v
      WHERE c.estado = 'reservado' ORDER BY c.procesado_en DESC LIMIT ${LINEAS}`),
    env.DB.prepare(`SELECT p.reserva_id AS reserva, p.enviado_en AS cuando, p.recepcionista AS por, p.recibido_en AS recibida, p.empresa, coalesce(h.name, 'Enlace general') AS origen FROM agente_pedidos p
      LEFT JOIN agente_enlaces e ON e.codigo = p.codigo LEFT JOIN hotels h ON h.id = e.hotel_id ORDER BY p.enviado_en DESC LIMIT ${LINEAS}`),
    env.DB.prepare("SELECT * FROM agente_cupos"),
    env.DB.prepare("SELECT reserva_id, fila FROM agente_eliminadas"),
  ])
  const lineas = [...correos.results.map((una) => ({ ...una, origen: "Página (Gmail)" })), ...pedidos.results].sort((a, b) => b.cuando - a.cuando).slice(0, LINEAS)
  const { results: vivas } = await env.DB.prepare("SELECT id, code, customer_name, people, date, time, tour_id, status FROM reservations WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(lineas.map(({ reserva }) => reserva))).all()
  const filas = new Map([...eliminadas.results.map(({ reserva_id, fila }) => [reserva_id, { ...JSON.parse(fila), eliminada: true }]), ...vivas.map((fila) => [fila.id, fila])])
  const cupo = new Map(cupos.results.map((uno) => [uno.reserva_id, uno]))
  return {
    dueno: esDueno(env, usuario),
    lineas: lineas.flatMap(({ reserva, correo, cuando, origen, empresa, por, recibida }) => {
      const fila = filas.get(reserva)
      if (!fila) return []
      const tour = catalogos.tour.find(({ id }) => id === fila.tour_id)
      const viva = !fila.eliminada && fila.status !== "cancelled"
      return [{
        id: reserva, correo: correo ?? null, cuando, origen, empresa: empresa ?? null, por, codigo: fila.code, cliente: fila.customer_name, personas: fila.people, fecha: fila.date, hora: fila.time, tour: tour?.name ?? null,
        estado: fila.eliminada ? "eliminada" : viva ? "agregada" : "deshecha", entradas: viva && cupo.has(reserva) && cupo.get(reserva).hay === null, aprobar: viva && !correo && !recibida, parque: esParque(tour),
      }]
    }),
  }
}

/** El dueño dice si quedan entradas del parque. Con un sí, el agente ya le puede confirmar al cliente. Con un no, la reserva se cancela. */
export async function responderCupo(env, { reserva, hay }, usuario, nombre, ahora) {
  if (!esDueno(env, usuario)) throw new Aviso("Solo el dueño dice si hay entradas del parque.")
  const id = String(reserva ?? "")
  const nuevo = await env.DB.prepare("UPDATE agente_cupos SET hay = ?, por = ?, respondido_en = ? WHERE reserva_id = ? AND hay IS NULL RETURNING reserva_id").bind(hay ? 1 : 0, nombre, ahora, id).first()
  if (!nuevo) throw new Aviso("Ya se había respondido si hay entradas para esta reserva.")
  await env.DB.prepare("UPDATE reservations SET note = replace(note, ?, ?), updated_at = ? WHERE id = ? AND organization_id = ?")
    .bind(FALTAN_ENTRADAS, hay ? `${nombre} confirmó que hay entradas del parque.` : "No hay entradas del parque.", ahora, id, env.ORGANIZACION_ID).run()
  if (!hay) await cambiarAgregada(env, { reserva: id }, usuario, ahora)
}

/** El botón "Agendar": la persona completa lo que faltaba y el agente registra la reserva. Al cliente no se le escribe. */
export async function agendar(env, catalogos, { id, pedidos }, usuario, nombre, ahora) {
  const { results } = await env.DB.prepare("SELECT * FROM agente_correos WHERE estado = 'revisar' AND recibido_en > ? ORDER BY recibido_en").bind(ahora - VENTANA).all()
  const grupo = porCliente(results.map(conDatos)).find((suyas) => suyas.some((fila) => fila.id === String(id)))
  if (!grupo) throw new Aviso("Esta solicitud ya se atendió. Vuelve a abrir la página para ver el historial al día.")
  const ultima = grupo.at(-1)
  const dato = (campo) => grupo.map(({ datos }) => datos[campo]).findLast(Boolean) ?? null
  const datos = { ...ultima.datos, cliente: dato("cliente") ?? dato("correo"), correo: dato("correo"), telefono: dato("telefono"), hotel: dato("hotel"), notas: dato("notas"), pagado: dato("pagado") ?? undefined, agendada_por: nombre }
  if (!datos.cliente) throw new Aviso("Este correo no dice el nombre del cliente. Créala en Epic con Nueva reserva.")
  const listos = []
  for (const uno of Array.isArray(pedidos) ? pedidos.slice(0, 10) : []) {
    const tour = activos(catalogos.tour).find((otro) => otro.id === uno?.tour)
    if (!tour) throw new Aviso("Elige el tour.")
    const salida = momentoSalida(String(uno.fecha ?? ""), String(uno.hora ?? ""))
    if (!salida) throw new Aviso(`${tour.name}: escribe la fecha y la hora.`)
    if (salida <= ahora) throw new Aviso(`${tour.name}: esa salida ya pasó.`)
    const personas = Number(uno.personas)
    if (!Number.isInteger(personas) || personas < 1 || personas > 200) throw new Aviso(`${tour.name}: escribe cuántas personas van.`)
    const igual = await repetida(env, { ...datos, fecha: uno.fecha, personas }, tour)
    if (igual || listos.some((otro) => otro.tour.id === tour.id && otro.fecha === uno.fecha))
      throw new Aviso(igual ? `Ya existe la reserva ${igual.code} de ${igual.customer_name} para ese tour el ${fechaLegible(uno.fecha)}.` : `${tour.name} está dos veces el mismo día.`)
    if (estaCerrado(tour, uno.fecha)) throw new Aviso("El parque Manuel Antonio cierra los martes. Elige otro día.")
    listos.push({ tour, fecha: uno.fecha, hora: uno.hora, personas })
  }
  if (!listos.length) throw new Aviso("Elige al menos un tour.")
  const ids = await crear(env, ultima, datos, listos, delCatalogo(activos(catalogos.hotel), datos.hotel), ahora, grupo.map((fila) => fila.id))
  await env.DB.batch(ids.map((reserva) => anotar(env, reserva, usuario, ahora)))
}

/** Deshacer la deja cancelada, y se puede volver a poner. Queda también en Cambios guardados. */
export async function cambiarAgregada(env, { reserva, volver }, usuario, ahora) {
  const fila = await env.DB.prepare("SELECT id, code, customer_name, status FROM reservations WHERE id = ? AND organization_id = ? AND id LIKE 'res\\_agente\\_%' ESCAPE '\\'").bind(String(reserva ?? ""), env.ORGANIZACION_ID).first()
  if (!fila) throw new Aviso("No encontré esa reserva.")
  const status = volver ? "confirmed" : "cancelled"
  if (fila.status === status) return
  const { id } = await guardarPropuesta(env, [{
    tipo: "cambiar", tabla: "reservations", id: fila.id, antes: { status: fila.status }, despues: { status }, avisos: [],
    titulo: `${fila.code}, ${fila.customer_name}`, lineas: [{ campo: "Estado", antes: volver ? "Cancelada" : "Confirmada", despues: volver ? "Confirmada" : "Cancelada" }],
  }], usuario, ahora)
  await aprobar(env, { id }, usuario, ahora)
}
