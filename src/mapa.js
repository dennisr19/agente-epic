import { empujar } from "./empuje.js"
import { nuevoEnlace } from "./hoteles.js"
import { salidas } from "./operacion.js"
import { Aviso } from "./panel/catalogo.js"
import { numeroWhatsApp, simplificar } from "./texto.js"
import { enCostaRica, momentoSalida, sumarDias } from "./tiempo.js"

const MINUTO = 60_000
const HORA = 60 * MINUTO
/** Antes de la primera recogida y después de la última: fuera de eso, la ubicación de nadie se guarda ni se muestra. */
const ANTES = 90 * MINUTO
const DESPUES = 6 * HORA
const TARDE = 10 * MINUTO
/** Pasado este rato sin noticias, la posición se muestra como vieja. */
const FRESCA = 5 * MINUTO
/** Las recogidas de un mismo tour y guía con poca diferencia son un solo grupo. */
const MISMO_GRUPO = 45 * MINUTO

const clave = ({ tipo, id }) => `${tipo}:${id}`
const primerNombre = (nombre) => nombre.trim().split(/\s+/)[0]

function personasDe(fila) {
  const chofer = fila.chofer_id && simplificar(fila.conductor) !== "pendiente"
  return [
    ...fila.equipo.filter(({ guia_id }) => guia_id).map(({ guia_id, guia, telefono }) => ({ tipo: "guia", id: guia_id, nombre: guia, telefono })),
    ...(chofer ? [{ tipo: "chofer", id: fila.chofer_id, nombre: fila.conductor, telefono: fila.telefono_chofer }] : []),
  ]
}

/** Las reservas de un día como salen a la calle: juntas si comparten tour, guía y casi la misma hora. */
export function agrupar(filas) {
  const grupos = []
  for (const fila of filas) {
    const hora = momentoSalida(fila.date, fila.time ?? "")
    const abierto = grupos.find(
      (grupo) => grupo.tour_id === fila.tour_id && grupo.guia_id === fila.guia_id &&
        (grupo.ultima === hora || (hora && grupo.ultima && fila.guia_id && hora - grupo.ultima <= MISMO_GRUPO)),
    )
    if (abierto) {
      abierto.filas.push(fila)
      abierto.ultima = hora
    } else grupos.push({ tour_id: fila.tour_id, guia_id: fila.guia_id, tour: fila.tour?.replace(/\s+/g, " ").trim() ?? "Tour por confirmar", hora: fila.time, primera: hora, ultima: hora, filas: [fila] })
  }
  return grupos.map((grupo) => ({
    ...grupo,
    personas: [...new Map(grupo.filas.flatMap(personasDe).map((persona) => [clave(persona), persona])).values()],
  }))
}

const dentro = ({ primera, ultima }, ahora) => Boolean(primera) && ahora >= primera - ANTES && ahora <= ultima + DESPUES

/** Lo que pasa hoy en la calle: cada grupo con sus recogidas y con la última posición de quien lo lleva. */
async function enLaCalle(env, ahora) {
  const { fecha: hoy } = enCostaRica(ahora)
  const [filas, equipo, posiciones, recogidas, pedidos] = await Promise.all([
    salidas(env, hoy),
    env.DB.prepare("SELECT * FROM agente_equipo").all(),
    env.DB.prepare("SELECT * FROM agente_posiciones WHERE en > ?").bind(ahora - DESPUES).all(),
    env.DB.prepare("SELECT c.* FROM agente_recogidas c JOIN reservations r ON r.id = c.reserva_id WHERE r.date = ?").bind(hoy).all(),
    env.DB.prepare("SELECT p.reserva_id, p.habitacion FROM agente_pedidos p JOIN reservations r ON r.id = p.reserva_id WHERE r.date = ?").bind(hoy).all(),
  ])
  const enlaces = new Map(equipo.results.map((uno) => [clave({ tipo: uno.tipo, id: uno.persona_id }), uno]))
  const lugares = new Map(posiciones.results.map((uno) => [uno.codigo, uno]))
  const marcas = new Map(recogidas.results.map((uno) => [uno.reserva_id, uno]))
  const habitaciones = new Map(pedidos.results.map((uno) => [uno.reserva_id, uno.habitacion]))
  const grupos = agrupar(filas).map(({ filas: suyas, ...grupo }) => {
    const reservas = suyas.map((fila) => ({
      id: fila.id, codigo: fila.code, hora: fila.time, cliente: fila.cliente, personas: fila.people, hotel: fila.hotel,
      recogida: fila.pickup_point, habitacion: habitaciones.get(fila.id) ?? null,
      estado: marcas.get(fila.id)?.estado ?? null, marcada: marcas.get(fila.id)?.en ?? null,
    }))
    const activo = dentro(grupo, ahora)
    const personas = grupo.personas.map((persona) => {
      const enlace = enlaces.get(clave(persona))
      const lugar = activo && enlace ? lugares.get(enlace.codigo) : null
      return {
        ...persona, enlace: enlace?.codigo ?? null, usa: Boolean(enlace?.usado_en > ahora - 3 * 24 * HORA),
        lugar: lugar ? { lat: lugar.lat, lng: lugar.lng, precision: lugar.precision_m, en: lugar.en, fresca: lugar.en > ahora - FRESCA } : null,
      }
    })
    return { ...grupo, reservas, personas, estado: comoVaElGrupo(grupo, reservas, personas, ahora) }
  })
  return { hoy, grupos, enlaces }
}

const vaTarde = ({ hora, estado }, grupo, ahora) => {
  const salida = momentoSalida(enCostaRica(grupo.primera ?? ahora).fecha, hora ?? "")
  return !estado && Boolean(salida) && ahora > salida + TARDE
}

function comoVaElGrupo(grupo, reservas, personas, ahora) {
  if (!grupo.primera) return "sin_hora"
  if (ahora > grupo.ultima + DESPUES) return "terminado"
  if (reservas.every(({ estado }) => estado)) return reservas.some(({ estado }) => estado === "subio") ? "en_tour" : "nadie"
  if (reservas.some((una) => vaTarde(una, grupo, ahora))) return personas.some(({ usa }) => usa) ? "tarde" : "sin_noticias"
  return personas.some(({ lugar }) => lugar?.fresca) ? "en_camino" : "por_salir"
}

/** Quien todavía no tiene enlace recibe uno. Los que ya existen no cambian. */
export async function asegurarEquipo(env, ahora) {
  const { results } = await env.DB.prepare(
    `SELECT 'guia' AS tipo, id FROM guides g WHERE organization_id = ?1 AND active = 1 AND name NOT LIKE '%&%' AND lower(trim(name)) <> 'pendiente'
       AND NOT EXISTS (SELECT 1 FROM agente_equipo e WHERE e.tipo = 'guia' AND e.persona_id = g.id)
     UNION ALL
     SELECT 'chofer', id FROM drivers d WHERE organization_id = ?1 AND active = 1 AND lower(trim(name)) <> 'pendiente'
       AND NOT EXISTS (SELECT 1 FROM agente_equipo e WHERE e.tipo = 'chofer' AND e.persona_id = d.id)`,
  )
    .bind(env.ORGANIZACION_ID)
    .all()
  if (results.length)
    await env.DB.batch(results.map(({ tipo, id }) =>
      env.DB.prepare("INSERT OR IGNORE INTO agente_equipo (codigo, tipo, persona_id, creado_en) VALUES (?, ?, ?, ?)").bind(nuevoEnlace(), tipo, id, ahora)))
}

/** El enlace para seguir al grupo de cada reserva. */
export async function asegurarViajes(env, reservas, ahora) {
  if (!reservas.length) return new Map()
  const buscar = async () => new Map((await env.DB.prepare("SELECT reserva_id, codigo FROM agente_viajes WHERE reserva_id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(reservas)).all()).results.map(({ reserva_id, codigo }) => [reserva_id, codigo]))
  const viajes = await buscar()
  const faltan = reservas.filter((id) => !viajes.has(id))
  if (!faltan.length) return viajes
  await env.DB.batch(faltan.map((id) => env.DB.prepare("INSERT OR IGNORE INTO agente_viajes (codigo, reserva_id, creado_en) VALUES (?, ?, ?)").bind(nuevoEnlace(), id, ahora)))
  return buscar()
}

/** Para el panel: los grupos de hoy en el mapa, y el enlace de cada guía y chofer. */
export async function verMapa(env, dueno, ahora) {
  await asegurarEquipo(env, ahora)
  const { hoy, grupos } = await enLaCalle(env, ahora)
  const viajes = await asegurarViajes(env, grupos.flatMap(({ reservas }) => reservas.map(({ id }) => id)), ahora)
  const { results: equipo } = await env.DB.prepare(
    `SELECT e.codigo, e.tipo, e.usado_en, coalesce(g.name, d.name) AS nombre, coalesce(g.phone, d.phone) AS telefono FROM agente_equipo e
     LEFT JOIN guides g ON e.tipo = 'guia' AND g.id = e.persona_id AND g.active = 1 AND g.organization_id = ?1
     LEFT JOIN drivers d ON e.tipo = 'chofer' AND d.id = e.persona_id AND d.active = 1 AND d.organization_id = ?1
     WHERE nombre IS NOT NULL ORDER BY nombre COLLATE NOCASE`,
  )
    .bind(env.ORGANIZACION_ID)
    .all()
  return {
    hoy, ahora, dueno,
    grupos: grupos.map(({ tour, hora, estado, reservas, personas }) => ({
      tour, hora, estado, reservas, viaje: viajes.get(reservas[0].id),
      personas: personas.map(({ tipo, nombre, telefono, enlace, lugar }) => ({ tipo, nombre, telefono: numeroWhatsApp(telefono), enlace, lugar })),
    })),
    equipo: equipo.map(({ codigo, tipo, nombre, telefono, usado_en }) => ({ codigo, tipo, nombre, telefono: numeroWhatsApp(telefono), usado: usado_en })),
  }
}

/** Un código nuevo deja sin efecto el anterior: sirve si el enlace llegó a quien no era. */
export async function cambiarEquipo(env, { codigo }, ahora) {
  const nuevo = nuevoEnlace()
  await env.DB.batch([
    env.DB.prepare("DELETE FROM agente_posiciones WHERE codigo = ?").bind(String(codigo)),
    env.DB.prepare("UPDATE agente_equipo SET codigo = ?, creado_en = ?, usado_en = NULL WHERE codigo = ?").bind(nuevo, ahora, String(codigo)),
  ])
  return verMapa(env, true, ahora)
}

const responder = (datos, estado = 200) => Response.json(datos, { status: estado, headers: { "Cache-Control": "no-store" } })

/** Lo que ve un guía o un chofer: solo sus salidas. Las de mañana, solo si el dueño ya las autorizó. */
async function verMisTours(env, persona, ahora) {
  const { hoy, grupos } = await enLaCalle(env, ahora)
  const manana = sumarDias(hoy, 1)
  const autorizada = await env.DB.prepare("SELECT 1 FROM agente_autorizaciones WHERE fecha = ?").bind(manana).first()
  const mio = ({ personas }) => personas.some((una) => clave(una) === clave(persona))
  const deHoy = grupos.filter(mio)
  const mios = deHoy.filter(({ primera }) => primera)
  const viajes = await asegurarViajes(env, deHoy.map(({ reservas: [{ id }] }) => id), ahora)
  const lugar = await env.DB.prepare("SELECT en FROM agente_posiciones WHERE codigo = ?").bind(persona.codigo).first()
  const quienes = ({ personas }) => personas.filter((una) => clave(una) !== clave(persona)).map(({ tipo, nombre }) => ({ tipo, nombre }))
  return {
    nombre: primerNombre(persona.nombre), hoy,
    abre: mios.length ? Math.min(...mios.map(({ primera }) => primera)) - ANTES : null,
    cierra: mios.length ? Math.max(...mios.map(({ ultima }) => ultima)) + DESPUES : null,
    compartida: lugar?.en ?? null,
    grupos: deHoy.map((grupo) => ({ tour: grupo.tour, hora: grupo.hora, con: quienes(grupo), viaje: viajes.get(grupo.reservas[0].id), reservas: grupo.reservas })),
    manana: autorizada
      ? agrupar(await salidas(env, manana)).filter(mio).map((grupo) => ({
          tour: grupo.tour, hora: grupo.hora, con: quienes(grupo),
          reservas: grupo.filas.map((fila) => ({ id: fila.id, hora: fila.time, cliente: fila.cliente, personas: fila.people, hotel: fila.hotel, recogida: fila.pickup_point })),
        }))
      : [],
  }
}

const usado = (env, codigo, ahora) => env.DB.prepare("UPDATE agente_equipo SET usado_en = ? WHERE codigo = ?").bind(ahora, codigo)

async function guardarLugar(env, persona, { lat, lng, precision }, ahora) {
  if (![lat, lng].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Aviso("El teléfono no dio una ubicación válida.")
  const { abre, cierra } = await verMisTours(env, persona, ahora)
  if (!abre || ahora < abre || ahora > cierra) return { fuera: true }
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO agente_posiciones (codigo, lat, lng, precision_m, en) VALUES (?, ?, ?, ?, ?)")
      .bind(persona.codigo, lat, lng, Number.isFinite(precision) ? Math.round(precision) : null, ahora),
    usado(env, persona.codigo, ahora),
  ])
  return { guardada: ahora }
}

async function marcar(env, persona, { reserva, estado }, ahora) {
  const { grupos } = await enLaCalle(env, ahora)
  const grupo = grupos.find(({ personas, reservas }) => personas.some((una) => clave(una) === clave(persona)) && reservas.some(({ id }) => id === reserva))
  if (!grupo) throw new Aviso("Esa reserva ya no está en tus tours de hoy.")
  const una = grupo.reservas.find(({ id }) => id === reserva)
  const nuevo = ["subio", "no_llego"].includes(estado) ? estado : null
  if (una.estado !== nuevo) {
    await env.DB.batch([
      nuevo
        ? env.DB.prepare("INSERT OR REPLACE INTO agente_recogidas (reserva_id, estado, codigo, en) VALUES (?, ?, ?, ?)").bind(reserva, nuevo, persona.codigo, ahora)
        : env.DB.prepare("DELETE FROM agente_recogidas WHERE reserva_id = ?").bind(reserva),
      usado(env, persona.codigo, ahora),
    ])
    if (nuevo === "no_llego")
      await empujar(env, {
        titulo: `No llegó: ${una.cliente}, ${una.personas} pax`,
        texto: `${grupo.tour}, ${una.hora}${una.hotel ? `, ${una.hotel}` : ""}. Lo marcó ${persona.nombre}.`, url: "/asistente?mapa", etiqueta: `recogida:${reserva}`,
      })
  }
  return verMisTours(env, persona, ahora)
}

/** La puerta de los guías y choferes: el código solo da acceso a sus propias salidas. */
export async function atenderGuia(env, peticion, ahora = Date.now()) {
  const url = new URL(peticion.url)
  const persona = await env.DB.prepare(
    `SELECT e.codigo, e.tipo, e.persona_id AS id, coalesce(g.name, d.name) AS nombre FROM agente_equipo e
     LEFT JOIN guides g ON e.tipo = 'guia' AND g.id = e.persona_id AND g.active = 1 AND g.organization_id = ?1
     LEFT JOIN drivers d ON e.tipo = 'chofer' AND d.id = e.persona_id AND d.active = 1 AND d.organization_id = ?1
     WHERE e.codigo = ?2`,
  )
    .bind(env.ORGANIZACION_ID, url.pathname.split("/").at(-1))
    .first()
  if (!persona?.nombre) return responder({ error: "Este enlace ya no funciona. Pídele uno nuevo a Epic." }, 404)
  try {
    if (peticion.method === "GET") return responder(await verMisTours(env, persona, ahora))
    if (peticion.method !== "POST" || peticion.headers.get("origin") !== url.origin) return responder({ error: "No permitido" }, 403)
    const cuerpo = await peticion.json()
    if (cuerpo.lugar) return responder(await guardarLugar(env, persona, cuerpo.lugar, ahora))
    if (cuerpo.reserva) return responder(await marcar(env, persona, cuerpo, ahora))
    await env.DB.prepare("DELETE FROM agente_posiciones WHERE codigo = ?").bind(persona.codigo).run()
    return responder({})
  } catch (error) {
    if (error instanceof Aviso) return responder({ aviso: error.message })
    console.error(JSON.stringify({ evento: "guia:falla", error: String(error?.stack ?? error).slice(0, 800) }))
    return responder({ error: "No se pudo enviar. Inténtalo otra vez." }, 500)
  }
}

/** El enlace de un grupo, para el hotel o el huésped: dónde viene, sin nombres ni hoteles de nadie. */
export async function atenderViaje(env, peticion, ahora = Date.now()) {
  const viaje = await env.DB.prepare("SELECT v.reserva_id, r.date FROM agente_viajes v JOIN reservations r ON r.id = v.reserva_id WHERE v.codigo = ? AND r.organization_id = ?")
    .bind(new URL(peticion.url).pathname.split("/").at(-1), env.ORGANIZACION_ID)
    .first()
  if (peticion.method !== "GET" || !viaje) return responder({ error: "no_existe" }, 404)
  const { hoy, grupos } = await enLaCalle(env, ahora)
  const grupo = grupos.find(({ reservas }) => reservas.some(({ id }) => id === viaje.reserva_id))
  if (!grupo) return responder({ estado: viaje.date > hoy ? "por_salir" : "terminado", quienes: [] })
  return responder({
    ahora, tour: grupo.tour, hora: grupo.hora,
    // Lo que solo le sirve a la oficina no sale de aquí.
    estado: { tarde: "en_camino", sin_noticias: "por_salir", sin_hora: "por_salir", nadie: "terminado" }[grupo.estado] ?? grupo.estado,
    recogidas: grupo.reservas.filter(({ estado }) => estado).length, paradas: grupo.reservas.length,
    quienes: grupo.personas.map(({ tipo, nombre, lugar }) => ({ tipo, nombre: primerNombre(nombre), lugar })),
  })
}

/** Cada 5 minutos: avisa una sola vez si alguien sigue esperando, y borra las posiciones viejas. */
export async function vigilarMapa(env, ahora) {
  await asegurarEquipo(env, ahora)
  await env.DB.prepare("DELETE FROM agente_posiciones WHERE en < ?").bind(ahora - DESPUES).run()
  const { grupos } = await enLaCalle(env, ahora)
  for (const grupo of grupos.filter(({ estado }) => estado === "tarde")) {
    const esperan = grupo.reservas.filter((una) => vaTarde(una, grupo, ahora))
    const nuevos = []
    for (const una of esperan)
      if (await env.DB.prepare("INSERT OR IGNORE INTO agente_tareas (clave, detalle, hecho_en) VALUES (?, '', ?) RETURNING clave").bind(`tarde:${una.id}`, ahora).first()) nuevos.push(una)
    if (!nuevos.length) continue
    await empujar(env, {
      titulo: `Va tarde: ${grupo.tour}, ${grupo.hora}`,
      texto: `Falta recoger a ${nuevos.map(({ cliente, hotel }) => (hotel ? `${cliente} en ${hotel}` : cliente)).join(", ")}. ${grupo.personas.map(({ nombre }) => nombre).join(" y ")}.`,
      url: "/asistente?mapa", etiqueta: `tarde:${nuevos[0].id}`,
    })
  }
}
