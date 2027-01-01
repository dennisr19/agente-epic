import { enviarCorreo, puedeAvisar } from "./avisos.js"
import { Aviso } from "./panel/catalogo.js"
import { anotarEntradas, entraAlParque, leerFoto, validarEntradas } from "./panel/entradas.js"
import { dolares } from "./panel/valores.js"
import { refrescar } from "./refrescar.js"
import { estrenarAparatoHotel, guardarAparatoHotel, llavePublica, quitarAparato, timbrar } from "./empuje.js"
import { anotarAviso, avisarOtraVez, HORA_CONSULTADA, marcarRecibido, SUYO, suyo } from "./insistir.js"
import { COLUMNAS, comoSolicitud, pedirCambio, ULTIMA } from "./solicitudes.js"
import { escaparHtml, simplificar, sinDocumentos } from "./texto.js"
import { enCostaRica, fechaLegible, momentoSalida, sumarDias } from "./tiempo.js"

const UN_DIA = 86_400_000
const MAXIMO_DIARIO = 60
const PRONTO = 12 * 60 * 60 * 1000
const GRUPO_GRANDE = 15
const FOTOS_DIARIAS = 80
/** Tours del catálogo que son de una agencia o de uso interno: un hotel no los pide. */
const INTERNOS = /intrepid|gadventures|prepagado|alquiler|transfer|^rainmaker privado$/i

/**
 * El horario que dio el dueño para el formulario de un hotel, por tour: `horas` (solo esas; sin ellas la escoge el recepcionista),
 * `cotiza` (Epic pone el precio) o `fuera` (no se ofrece). Con `consulta`, el hotel puede preguntar por otra hora. Vive en `agente_ajustes`, con la clave `horarios:<hotel>`: se edita sin publicar.
 */
async function horarioDe(env, hotel) {
  const fila = hotel && (await env.DB.prepare("SELECT valor FROM agente_ajustes WHERE clave = ?").bind(`horarios:${hotel}`).first())
  return { tours: {}, ...(fila && JSON.parse(fila.valor)) }
}

/** El enlace general no es de ningún hotel: lo usa cualquiera, y cada aparato se identifica con un código que creó él mismo. */
const GENERAL = "*"

async function buscarEnlace(env, codigo, aparato) {
  const enlace = await env.DB.prepare(
    `SELECT e.*, h.name AS hotel FROM agente_enlaces e LEFT JOIN hotels h ON h.id = e.hotel_id
     WHERE e.codigo = ? AND e.activo = 1 AND (h.organization_id = ? OR e.hotel_id = '${GENERAL}')`,
  )
    .bind(codigo, env.ORGANIZACION_ID)
    .first()
  if (enlace?.hotel_id !== GENERAL) return enlace
  return { ...enlace, general: true, hotel_id: null, hotel: null, aparato: /^[a-f0-9-]{36}$/.test(aparato ?? "") ? aparato : null }
}

/** "Hotel Parador" y "parador" son el mismo. Si no se reconoce, la reserva queda con lo que la persona escribió. */
const NOMBRE_COMUN = /\b(hotel|resort|the|el|la|los|las|restaurante?)\b/g
async function reconocerHotel(env, escrito) {
  if (!escrito) return null
  const claves = (nombre) => [simplificar(nombre), simplificar(nombre).replace(NOMBRE_COMUN, "").replace(/ +/g, " ").trim()]
  const { results } = await env.DB.prepare("SELECT id, name FROM hotels WHERE organization_id = ? AND active = 1").bind(env.ORGANIZACION_ID).all()
  const [exacto, corto] = claves(escrito)
  const iguales = results.filter(({ name }) => corto && claves(name)[1] === corto)
  return results.find(({ name }) => claves(name)[0] === exacto) ?? (iguales.length === 1 ? iguales[0] : null)
}

/** El valor que más se repite en las últimas reservas, si de verdad se repite. */
function habitual(valores) {
  const recientes = valores.slice(0, 10)
  const [mejor] = [...new Set(recientes)].map((valor) => [valor, recientes.filter((otro) => otro === valor).length]).sort((a, b) => b[1] - a[1])
  return mejor?.[1] >= 2 ? mejor[0] : null
}

/** Los tours que se le ofrecen a ese hotel, los que más pide primero, con su precio y su depósito de siempre. Las horas son las que dio el dueño para ese hotel; sin ellas, el recepcionista escoge la hora a mano. Sin hotel, van los más pedidos y ningún precio. */
async function toursDe(env, hotel) {
  const [horarios, { results: tours }, { results: veces }, { results: cobros }] = await Promise.all([
    horarioDe(env, hotel),
    env.DB.prepare("SELECT id, name, price_cents FROM tours WHERE organization_id = ? AND active = 1").bind(env.ORGANIZACION_ID).all(),
    env.DB.prepare(
      `SELECT tour_id, count(*) AS todas, sum(hotel_id = ?) AS suyas FROM reservations
       WHERE organization_id = ? AND status <> 'cancelled' GROUP BY tour_id`,
    )
      .bind(hotel, env.ORGANIZACION_ID)
      .all(),
    env.DB.prepare(
      `SELECT tour_id, net_rate_cents AS precio, deposit_cents / people AS deposito FROM reservations
       WHERE organization_id = ? AND hotel_id = ? AND status <> 'cancelled' AND net_rate_cents > 0 ORDER BY date DESC LIMIT 200`,
    )
      .bind(env.ORGANIZACION_ID, hotel)
      .all(),
  ])
  return tours
    .map(({ id, name, price_cents }) => {
      const horario = horarios.tours[id]
      const { todas = 0, suyas = 0 } = veces.find(({ tour_id }) => tour_id === id) ?? {}
      const pedidas = hotel ? suyas ?? 0 : todas
      const suyos = cobros.filter(({ tour_id }) => tour_id === id)
      return {
        id, nombre: name.replace(/\s+/g, " ").trim(), horas: horario?.horas ?? [], fijo: Boolean(horario?.horas), consulta: Boolean(horario?.horas && horarios.consulta), cotiza: Boolean(horario?.cotiza), pedidas, parque: entraAlParque(name),
        precio: hotel && (habitual(suyos.map(({ precio }) => precio)) ?? price_cents) / 100, deposito: hotel && (habitual(suyos.map(({ deposito }) => deposito)) ?? 0) / 100,
        visible: !INTERNOS.test(name) && !horario?.fuera && (horario || price_cents > 0 || (hotel && pedidas > 0)),
      }
    })
    .filter(({ visible }) => visible)
    .sort((a, b) => b.pedidas - a.pedidas || a.nombre.localeCompare(b.nombre))
    .map(({ visible, pedidas, ...tour }) => tour)
}

const PEDIDOS = `SELECT p.*, r.code, r.date, r.time, r.customer_name, r.people, r.status, r.net_rate_cents, r.deposit_cents, r.ticket_count,
  t.name AS tour, coalesce(p.empresa, h.name, p.recepcionista) AS hotel
  FROM agente_pedidos p JOIN reservations r ON r.id = p.reserva_id JOIN agente_enlaces e ON e.codigo = p.codigo
  LEFT JOIN tours t ON t.id = r.tour_id LEFT JOIN hotels h ON h.id = iif(e.hotel_id = '${GENERAL}', r.hotel_id, e.hotel_id)`

const saldo = (fila) => (fila.net_rate_cents * fila.people - fila.deposit_cents) / 100

/** Cómo va cada reserva, con los datos que Epic tiene ahora y no los que se enviaron. */
const comoVa = (fila) => ({
  id: fila.reserva_id, codigo: fila.code, fecha: fila.date, hora: fila.time, cliente: fila.customer_name, personas: fila.people, tour: fila.tour, tourId: fila.tour_id, anotada: fila.created_at,
  habitacion: fila.habitacion, general: Boolean(fila.aparato), recepcionista: fila.recepcionista, enviada: fila.enviado_en,
  estado: fila.status === "cancelled" ? "cancelada" : fila.recibido_en ? "recibida" : fila.enviado_en ? "enviada" : "confirmada",
  // El precio solo sale en las que envió el propio hotel.
  saldo: fila.enviado_en && fila.net_rate_cents ? saldo(fila) : null, pasaportes: fila.ticket_count,
  recibida: fila.recibido_en, por: fila.recibido_por, respuesta: fila.respuesta, avisada: fila.sono_en, consulta: Boolean(fila.consulta), propuesta: fila.recibido_en ? null : fila.propuesta, solicitud: comoSolicitud(fila),
})

/** Todas las reservas del hotel, las haya enviado por el enlace o las haya anotado Epic. Sin guías, y sin el precio de las que anotó Epic. */
async function verHotel(env, enlace) {
  const { results } = await env.DB.prepare(
    `SELECT r.id AS reserva_id, r.created_at, r.tour_id, r.code, r.date, r.time, r.customer_name, r.people, r.status, r.net_rate_cents, r.deposit_cents, r.ticket_count, t.name AS tour,
       p.habitacion, p.aparato, p.recepcionista, p.enviado_en, p.recibido_en, p.recibido_por, p.respuesta, p.sono_en, p.consulta, p.propuesta, ${COLUMNAS}
     FROM reservations r LEFT JOIN tours t ON t.id = r.tour_id LEFT JOIN agente_pedidos p ON p.reserva_id = r.id ${ULTIMA}
     WHERE r.organization_id = ? AND ${SUYO} ORDER BY r.date DESC, r.time DESC LIMIT 400`,
  )
    .bind(env.ORGANIZACION_ID, ...suyo(enlace))
    .all()
  return { hotel: enlace.hotel, general: enlace.general, reservas: results.map(comoVa) }
}

const leerMonto = (valor) => {
  const numero = Number(String(valor ?? "").replace(/[$\s]/g, "").replace(",", ".") || 0)
  if (!Number.isFinite(numero) || numero < 0 || numero > 5000) throw new Aviso("Revisa el precio y el depósito.")
  return Math.round(numero * 100)
}

/** Los pasajeros con pasaporte van a las entradas del parque; de los demás queda el nombre en la nota. */
function leerPasajeros(crudos) {
  const filas = (Array.isArray(crudos) ? crudos : []).slice(0, 60).map((uno) => ({ ...uno, nombre: limpio(uno?.nombre, 160), pasaporte: String(uno?.pasaporte ?? "").trim() }))
  const edad = ({ edad: escrita }) => (/^\d{1,3}$/.test(String(escrita ?? "").trim()) ? Number(escrita) : null)
  return {
    // SINAC cobra tarifa de niño hasta los 12 años.
    entradas: validarEntradas(filas.filter(({ pasaporte }) => pasaporte).map((uno) => ({ ...uno, tipo: edad(uno) === null ? uno.tipo : edad(uno) <= 12 ? "niño" : "adulto" }))),
    edades: filas.filter((uno) => uno.nombre && edad(uno) !== null).map((uno) => `${uno.nombre} ${edad(uno)}`),
    sinPasaporte: filas.filter(({ nombre, pasaporte }) => nombre && !pasaporte).map(({ nombre }) => nombre),
  }
}

const limpio = (valor, maximo) => sinDocumentos(valor).replace(/\s+/g, " ").trim().slice(0, maximo)

/** Lo que envía un recepcionista entra de una vez en Epic y le avisa al dueño. */
async function reservar(env, enlace, cuerpo, ahora) {
  const cliente = limpio(cuerpo.cliente, 120)
  const recepcionista = limpio(cuerpo.recepcionista, 60)
  const personas = Number(cuerpo.personas)
  // En el enlace general el hotel es opcional: a veces reserva una persona por su cuenta.
  const escrito = enlace.general ? limpio(cuerpo.empresa, 80) : ""
  const reconocido = await reconocerHotel(env, escrito)
  const hotel = enlace.general ? reconocido?.id ?? null : enlace.hotel_id
  const tour = (await toursDe(env, hotel)).find(({ id }) => id === cuerpo.tour)
  if (!tour) throw new Aviso("Escoge un tour.")
  const salida = momentoSalida(String(cuerpo.fecha), String(cuerpo.hora))
  if (!salida) throw new Aviso("Escoge la fecha y la hora.")
  const consulta = tour.fijo && !tour.horas.includes(cuerpo.hora)
  if (consulta && !(tour.consulta && cuerpo.consulta)) throw new Aviso(`${tour.nombre} sale a las ${tour.horas.join(" y ")}. Vuelve a abrir el enlace y escoge una de esas horas.`)
  if (salida <= ahora) throw new Aviso("Esa salida ya pasó.")
  if (salida > ahora + 400 * UN_DIA) throw new Aviso("Revisa el año de la fecha.")
  if (cliente.length < 2) throw new Aviso("Escribe el nombre del huésped.")
  if (!Number.isInteger(personas) || personas < 1 || personas > 60) throw new Aviso("¿Cuántas personas van?")
  if (enlace.general && !enlace.aparato) throw new Aviso("Este navegador no deja guardar datos. Ábrelo fuera del modo privado e inténtalo otra vez.")
  if (recepcionista.length < 2) throw new Aviso("Escribe tu nombre, para saber quién la envió.")
  if (!/^[a-f0-9-]{36}$/.test(cuerpo.envio ?? "")) throw new Aviso("Vuelve a abrir el enlace e inténtalo otra vez.")
  const precio = tour.cotiza ? 0 : cuerpo.precio === undefined ? (tour.precio || 0) * 100 : leerMonto(cuerpo.precio)
  const deposito = tour.cotiza ? 0 : leerMonto(cuerpo.deposito)
  if (deposito > precio) throw new Aviso("El depósito por persona no puede ser mayor que el precio.")
  const { entradas, edades, sinPasaporte } = leerPasajeros(cuerpo.pasajeros)
  const id = `res_hotel_${cuerpo.envio}`

  const { results: previas } = await env.DB.prepare(
    `SELECT r.* FROM reservations r WHERE r.organization_id = ? AND ${SUYO} AND r.tour_id = ? ORDER BY r.date, r.time`,
  )
    .bind(env.ORGANIZACION_ID, ...suyo(enlace), tour.id)
    .all()
  // El mismo envío repetido por mala señal no crea otra reserva.
  if (previas.some((fila) => fila.id === id)) return verHotel(env, enlace)
  const igual = previas.find((fila) => fila.status !== "cancelled" && fila.date === cuerpo.fecha && simplificar(fila.customer_name) === simplificar(cliente))
  if (igual) throw new Aviso(`${igual.customer_name} ya tiene ese tour ese día (${igual.code}).`)
  const { n } = await env.DB.prepare("SELECT count(*) AS n FROM agente_pedidos WHERE codigo = ? AND enviado_en > ?").bind(enlace.codigo, ahora - UN_DIA).first()
  if (n >= MAXIMO_DIARIO * (enlace.general ? 3 : 1)) throw new Aviso("Hoy ya se enviaron muchas reservas desde este enlace. Escríbele a Epic.")

  // En el general ese campo es el lugar donde se recoge al huésped.
  const habitacion = limpio(cuerpo.habitacion, enlace.general ? 120 : 40)
  const quien = reconocido?.name ?? (escrito || enlace.hotel || recepcionista)
  const nota = [
    consulta && HORA_CONSULTADA,
    `Enviada por ${recepcionista} desde el enlace ${enlace.general ? "general" : `de ${enlace.hotel}`}.`,
    escrito && !reconocido && `Hotel o empresa: ${escrito}.`,
    habitacion && `${enlace.general ? "Recoger en" : "Habitación"}: ${habitacion}.`,
    cuerpo.telefono && `Teléfono: ${limpio(cuerpo.telefono, 40)}.`,
    edades.length && `Edades: ${edades.join(", ")}.`,
    sinPasaporte.length && entradas.length && `Falta el pasaporte de ${sinPasaporte.join(", ")}.`,
    limpio(cuerpo.nota, 500),
  ].filter(Boolean).join(" ")
  const aviso = [
    consulta && `Consulta las ${cuerpo.hora}: ese tour sale a las ${tour.horas.join(" y ")}.`,
    salida - ahora < PRONTO && "Sale en menos de 12 horas.",
    personas > GRUPO_GRANDE && `Es un grupo de ${personas} personas.`,
    !precio && (tour.cotiza ? `Se cotiza: falta ponerle el precio para ${personas} ${personas === 1 ? "persona" : "personas"}.` : "Falta el precio."),
    escrito && !reconocido && `${escrito} no está entre los hoteles de Epic.`,
    tour.precio > 0 && precio > 0 && precio !== Math.round(tour.precio * 100) && `El precio es ${dolares(precio / 100)} por persona y el habitual es ${dolares(tour.precio)}.`,
  ].filter(Boolean).join(" ")
  // El consecutivo se calcula dentro del INSERT: dos altas a la vez no toman el mismo.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO reservations (id, organization_id, code, date, time, customer_name, people, tour_id, hotel_id, pickup_point, agent_id,
         net_rate_cents, deposit_cents, note, payment_pending, status, ticket_count, updated_at)
       SELECT ?1, ?2, 'T' || (coalesce(max(cast(substr(code, 2) AS integer)), 0) + 1), ?3, ?4, ?5, ?6, ?7, ?8, ?15, ?9, ?10, ?11, ?12, 1, 'confirmed', ?13, ?14
       FROM reservations WHERE organization_id = ?2 AND code LIKE 'T%'`,
    ).bind(id, env.ORGANIZACION_ID, cuerpo.fecha, cuerpo.hora, cliente, personas, tour.id, hotel, enlace.agente_id,
      precio, deposito * personas, nota, entradas.length, ahora, (enlace.general && habitacion) || null),
    env.DB.prepare("INSERT INTO agente_pedidos (reserva_id, codigo, recepcionista, habitacion, aviso, enviado_en, aparato, empresa, consulta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, enlace.codigo, recepcionista, habitacion || null, aviso || null, ahora, enlace.aparato ?? null, reconocido?.name ?? (escrito || null), consulta ? 1 : null),
    ...anotarEntradas(env, id, entradas),
  ])
  await refrescar(env)
  await timbrar(env, {
    titulo: `${consulta ? "Consulta de hora" : "Nueva reserva"} de ${quien}`,
    texto: `${cliente}, ${personas} pax. ${tour.nombre}, ${fechaLegible(cuerpo.fecha)}, ${cuerpo.hora}. La envió ${recepcionista}.${aviso ? ` ${aviso}` : ""}`,
    url: `/asistente?hoteles=${id}`, etiqueta: id,
  })
  await anotarAviso(env, "agente_pedidos", id, ahora)
  // Si el correo falla ahora, el turno de cada 5 minutos lo reintenta.
  await avisarPedidos(env, ahora).catch((error) => console.error(JSON.stringify({ evento: "hotel:sin-aviso", error: String(error) })))
  return verHotel(env, enlace)
}

/** El hotel acepta la hora que Epic le propuso: la reserva pasa a esa hora y queda aprobada. */
async function aceptarHora(env, enlace, reserva, ahora) {
  const fila = await env.DB.prepare(
    `SELECT r.*, p.propuesta, p.recibido_por, coalesce(p.empresa, h.name, p.recepcionista) AS hotel FROM reservations r JOIN agente_pedidos p ON p.reserva_id = r.id LEFT JOIN hotels h ON h.id = r.hotel_id
     WHERE r.id = ? AND ${SUYO} AND r.organization_id = ? AND p.propuesta IS NOT NULL AND p.recibido_en IS NULL AND r.status <> 'cancelled'`,
  )
    .bind(String(reserva), ...suyo(enlace), env.ORGANIZACION_ID)
    .first()
  if (!fila) throw new Aviso("Esa propuesta ya no está abierta. Actualiza la página para ver cómo quedó.")
  if (momentoSalida(fila.date, fila.propuesta) <= ahora) throw new Aviso("Esa hora ya pasó. Escríbele a Epic.")
  await env.DB.prepare("UPDATE reservations SET time = ?, updated_at = ? WHERE id = ? AND organization_id = ?").bind(fila.propuesta, ahora, fila.id, env.ORGANIZACION_ID).run()
  await marcarRecibido(env, fila.id, fila.recibido_por, null, ahora)
  await refrescar(env)
  await timbrar(env, {
    titulo: `${fila.hotel} aceptó las ${fila.propuesta}`,
    texto: `${fila.customer_name}, ${fila.people} pax, ${fechaLegible(fila.date)}. La reserva ${fila.code} ya quedó a esa hora.`,
    url: `/asistente?hoteles=${fila.id}`, etiqueta: `acepta-${fila.id}`,
  })
}

/** "Nueva reserva de Los Altos": un correo al dueño por cada una, con el acceso para marcarla como recibida. */
export async function avisarPedidos(env, ahora) {
  if (!puedeAvisar(env)) return
  const { results } = await env.DB.prepare(`${PEDIDOS} WHERE p.avisado_en IS NULL ORDER BY p.enviado_en LIMIT 10`).all()
  for (const fila of results) {
    const datos = [
      ["Tour", fila.tour], ["Recogida", `${fechaLegible(fila.date)}, ${fila.time}`], ["Huésped", fila.customer_name], ["Personas", fila.people],
      [fila.aparato ? "Recoger en" : "Habitación", fila.habitacion],
      ["Precio por persona", fila.net_rate_cents ? dolares(fila.net_rate_cents / 100) : "Sin definir"],
      [fila.aparato ? "Depósito" : "Depósito cargado a la habitación", fila.deposit_cents && dolares(fila.deposit_cents / 100)],
      ["Saldo que se le paga a Epic", fila.net_rate_cents && dolares(saldo(fila))],
      ["Pasaportes", fila.ticket_count && `${fila.ticket_count} de ${fila.people}`],
      ["La envió", fila.recepcionista], ["Código", fila.code],
    ].filter(([, valor]) => valor)
    await enviarCorreo(env, {
      asunto: `${fila.aviso ? "Revisar: nueva" : "Nueva"} reserva de ${fila.hotel}: ${fila.customer_name}, ${fila.people} pax`,
      clave: `pedido-${fila.reserva_id}`,
      html: [
        fila.aviso ? `<p><b>${escaparHtml(fila.aviso)}</b></p>` : "",
        `<ul>${datos.map(([nombre, valor]) => `<li><b>${nombre}:</b> ${escaparHtml(valor)}</li>`).join("")}</ul>`,
        `<p><a href="${escaparHtml(env.PANEL)}?hoteles=${encodeURIComponent(fila.reserva_id)}"><b>Abrirla y aprobarla</b></a></p>`,
        "<p>Ya está guardada en Epic. Al recepcionista le avisamos cuando la apruebes.</p>",
      ].join(""),
    })
    await env.DB.prepare("UPDATE agente_pedidos SET avisado_en = ? WHERE reserva_id = ?").bind(ahora, fila.reserva_id).run()
  }
}

/** Para el panel: lo que han enviado los hoteles y los enlaces que existen. */
export async function verPedidos(env) {
  const [pedidos, enlaces] = await Promise.all([
    env.DB.prepare(`${PEDIDOS} ORDER BY p.recibido_en IS NOT NULL OR r.status = 'cancelled', p.enviado_en DESC LIMIT 200`).all(),
    env.DB.prepare(
      `SELECT e.codigo, e.activo, e.hotel_id = '${GENERAL}' AS general, coalesce(h.name, 'Enlace general') AS hotel, a.name AS agente, count(p.id) AS enviadas, max(p.enviado_en) AS ultima, avg(p.recibido_en - p.enviado_en) AS tarda,
         (SELECT count(*) FROM agente_aparatos_hotel x WHERE x.codigo = e.codigo) AS aparatos
       FROM agente_enlaces e LEFT JOIN hotels h ON h.id = e.hotel_id LEFT JOIN agents a ON a.id = e.agente_id
       LEFT JOIN (SELECT r.id, q.codigo, q.enviado_en, q.recibido_en FROM agente_pedidos q JOIN reservations r ON r.id = q.reserva_id) p ON p.codigo = e.codigo
       WHERE h.organization_id = ? OR e.hotel_id = '${GENERAL}' GROUP BY e.codigo ORDER BY e.activo DESC, h.name`,
    )
      .bind(env.ORGANIZACION_ID)
      .all(),
  ])
  return { pedidos: pedidos.results.map((fila) => ({ ...comoVa(fila), hotel: fila.hotel, aviso: fila.aviso, avisos: fila.avisos })), enlaces: enlaces.results }
}

export const pedidosNuevos = async (env) =>
  (await env.DB.prepare(
    "SELECT count(*) AS n FROM agente_pedidos p JOIN reservations r ON r.id = p.reserva_id WHERE p.recibido_en IS NULL AND p.propuesta IS NULL AND r.status <> 'cancelled'",
  ).first()).n

const SIGNOS = "abcdefghjkmnpqrstuvwxyz23456789"
/** 14 letras al azar, sin las que se confunden: el código es la llave del enlace. */
export const nuevoEnlace = () => {
  let codigo = ""
  while (codigo.length < 14) for (const byte of crypto.getRandomValues(new Uint8Array(20))) if (byte < 248 && codigo.length < 14) codigo += SIGNOS[byte % SIGNOS.length]
  return codigo
}

export async function crearEnlace(env, catalogos, { hotel, agente }, usuario, ahora) {
  if (hotel !== GENERAL && !catalogos.hotel.some(({ id, active }) => id === hotel && active)) throw new Aviso("Escoge un hotel.")
  if (agente && !catalogos.agente.some(({ id }) => id === agente)) throw new Aviso("Ese agente ya no está en Epic.")
  await env.DB.prepare("INSERT INTO agente_enlaces (codigo, hotel_id, agente_id, usuario, creado_en) VALUES (?, ?, ?, ?, ?)")
    .bind(nuevoEnlace(), hotel, agente || null, usuario, ahora)
    .run()
}

export const cambiarEnlace = (env, { codigo, activo }) =>
  env.DB.prepare("UPDATE agente_enlaces SET activo = ? WHERE codigo = ?").bind(activo ? 1 : 0, String(codigo)).run()

/** Lee la foto de un pasaporte para llenar el formulario. Hay un tope diario porque cada lectura cuesta. */
async function leerFotoHotel(env, enlace, { foto, fecha }, ahora) {
  const { fecha: hoy } = enCostaRica(ahora)
  const clave = `fotos:${enlace.codigo}:${hoy}`
  const { detalle } = await env.DB.prepare(
    `INSERT INTO agente_tareas (clave, detalle, hecho_en) VALUES (?1, '1', ?2)
     ON CONFLICT (clave) DO UPDATE SET detalle = cast(detalle AS integer) + 1 RETURNING detalle`,
  )
    .bind(clave, ahora)
    .first()
  if (Number(detalle) > FOTOS_DIARIAS) throw new Aviso("Hoy ya se leyeron muchas fotos. Escribe los datos a mano.")
  return { pasajero: await leerFoto(env, foto, momentoSalida(String(fecha), "12:00") ? fecha : hoy, ahora) }
}

/** Activa o quita los avisos en el aparato de un recepcionista. Sin suscripción, entrega la llave para crearla. */
async function avisosHotel(env, enlace, { avisos, recepcionista }, ahora) {
  if (avisos.quitar) {
    await env.DB.prepare("DELETE FROM agente_aparatos_hotel WHERE endpoint = ? AND codigo = ?").bind(String(avisos.quitar), enlace.codigo).run()
    return {}
  }
  if (!avisos.suscripcion) return { llave: await llavePublica(env) }
  const aparato = await guardarAparatoHotel(env, avisos.suscripcion, enlace, limpio(recepcionista, 60), ahora)
  if (!aparato) throw new Aviso("Este aparato no acepta avisos.")
  const prueba = { titulo: "Avisos activados", texto: enlace.general ? "Aquí sabrás cuando Epic responda tus reservas." : `Aquí sabrás cuando Epic responda una reserva de ${enlace.hotel}.`, etiqueta: "prueba", toques: 1 }
  if (aparato.nuevo && !(await estrenarAparatoHotel(env, aparato.endpoint, prueba))) {
    await quitarAparato(env, aparato.endpoint)
    throw new Aviso("El aviso de prueba no salió. Inténtalo otra vez en un momento.")
  }
  return {}
}

const responder = (datos, estado = 200) => Response.json(datos, { status: estado, headers: { "Cache-Control": "no-store" } })

/** La única puerta sin sesión de Epic: el código del enlace solo da acceso a lo de ese hotel. */
export async function atenderHotel(env, peticion, ahora = Date.now()) {
  const url = new URL(peticion.url)
  const enlace = await buscarEnlace(env, url.pathname.split("/").at(-1), peticion.headers.get("x-aparato"))
  if (!enlace) return responder({ error: "Este enlace ya no funciona. Pídele uno nuevo a Epic." }, 404)
  try {
    if (peticion.method === "GET") return responder({ ...(await verHotel(env, enlace)), tours: await toursDe(env, enlace.hotel_id), hoy: enCostaRica(ahora).fecha })
    if (peticion.method !== "POST" || peticion.headers.get("origin") !== url.origin) return responder({ error: "No permitido" }, 403)
    const cuerpo = await peticion.json()
    if (cuerpo.avisos) return responder(await avisosHotel(env, enlace, cuerpo, ahora))
    if (cuerpo.recordar) {
      await avisarOtraVez(env, enlace, cuerpo.recordar, ahora)
      return responder(await verHotel(env, enlace))
    }
    if (cuerpo.aceptar) {
      await aceptarHora(env, enlace, cuerpo.aceptar, ahora)
      return responder(await verHotel(env, enlace))
    }
    if (cuerpo.solicitud) {
      await pedirCambio(env, enlace, cuerpo, ahora)
      return responder(await verHotel(env, enlace))
    }
    return responder(await (cuerpo.foto ? leerFotoHotel : reservar)(env, enlace, cuerpo, ahora))
  } catch (error) {
    if (error instanceof Aviso) return responder({ aviso: error.message })
    console.error(JSON.stringify({ evento: "hotel:falla", error: String(error?.stack ?? error).slice(0, 800) }))
    return responder({ error: "No se pudo enviar. Inténtalo otra vez." }, 500)
  }
}
