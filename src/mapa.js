import { empujar } from "./empuje.js"
import { nuevoEnlace } from "./hoteles.js"
import { salidas } from "./operacion.js"
import { Aviso } from "./panel/catalogo.js"
import { numeroWhatsApp, simplificar } from "./texto.js"
import { enCostaRica, momentoSalida, sumarDias } from "./tiempo.js"

const MINUTO = 60_000
const HORA = 60 * MINUTO
/** Antes de la primera recogida y después de la última. Fuera de eso solo se guarda la ubicación de quien aceptó que se vea siempre. */
const ANTES = 90 * MINUTO
const DESPUES = 6 * HORA
const TARDE = 10 * MINUTO
/** Pasado este rato sin noticias, la posición se muestra como vieja. */
const FRESCA = 5 * MINUTO
/** La app no repite la ubicación mientras el teléfono está quieto: da señal cada 15 minutos. */
const FRESCA_AUTO = 20 * MINUTO
/** Columna `auto`: 0 desde la página, 1 de la app solo en horas de tour, 2 de la app siempre. */
const SIEMPRE = 2
/** Un teléfono apagado o sin señal conserva su último punto este tiempo. */
const GUARDA = 3 * 24 * HORA
/** Las recogidas de un mismo tour y guía con poca diferencia son un solo grupo. */
const MISMO_GRUPO = 45 * MINUTO

/** En Epic varios están dos veces, como guía y como chofer. Es la misma persona con un solo teléfono: se reconoce por el nombre. */
const clave = ({ nombre }) => simplificar(nombre)
/** Notas que Epic tiene en la lista de choferes y no son personas. */
const NO_ES_PERSONA = /^(pendiente|ellos|transporte propio)\b/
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

/** Los guías y choferes activos, cada persona una vez con todos sus enlaces. El primero es el que se le envía. */
async function leerEquipo(env) {
  const { results } = await env.DB.prepare(
    `SELECT e.codigo, e.tipo, e.auto_en, e.usado_en, coalesce(g.name, d.name) AS nombre, coalesce(g.phone, d.phone) AS telefono FROM agente_equipo e
     LEFT JOIN guides g ON e.tipo = 'guia' AND g.id = e.persona_id AND g.active = 1 AND g.organization_id = ?1
     LEFT JOIN drivers d ON e.tipo = 'chofer' AND d.id = e.persona_id AND d.active = 1 AND d.organization_id = ?1
     WHERE nombre IS NOT NULL ORDER BY nombre COLLATE NOCASE, e.auto_en DESC, e.tipo DESC`,
  )
    .bind(env.ORGANIZACION_ID)
    .all()
  const equipo = new Map()
  for (const { codigo, ...uno } of results) {
    const persona = equipo.get(clave(uno))
    if (!persona) equipo.set(clave(uno), { ...uno, codigo, codigos: [codigo] })
    else {
      persona.codigos.push(codigo)
      persona.telefono ||= uno.telefono
      persona.usado_en = Math.max(persona.usado_en, uno.usado_en) || null
    }
  }
  return [...equipo.values()].filter((persona) => !NO_ES_PERSONA.test(clave(persona)))
}

/** Lo que pasa hoy en la calle: cada grupo con sus recogidas y con la última posición de quien lo lleva. */
async function enLaCalle(env, ahora) {
  const { fecha: hoy } = enCostaRica(ahora)
  const [filas, equipo, posiciones, recogidas, pedidos] = await Promise.all([
    salidas(env, hoy),
    leerEquipo(env),
    env.DB.prepare("SELECT * FROM agente_posiciones WHERE en > ?").bind(ahora - GUARDA).all(),
    env.DB.prepare("SELECT c.* FROM agente_recogidas c JOIN reservations r ON r.id = c.reserva_id WHERE r.date = ?").bind(hoy).all(),
    env.DB.prepare("SELECT p.reserva_id, p.habitacion FROM agente_pedidos p JOIN reservations r ON r.id = p.reserva_id WHERE r.date = ?").bind(hoy).all(),
  ])
  for (const uno of equipo) {
    const lugar = posiciones.results.filter(({ codigo }) => uno.codigos.includes(codigo)).sort((a, b) => b.en - a.en)[0]
    uno.siempre = lugar?.auto === SIEMPRE
    uno.lugar = lugar ? { lat: lugar.lat, lng: lugar.lng, precision: lugar.precision_m, en: lugar.en, fresca: lugar.en > ahora - (lugar.auto ? FRESCA_AUTO : FRESCA) } : null
  }
  const enlaces = new Map(equipo.map((uno) => [clave(uno), uno]))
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
      return { ...persona, enlace: enlace?.codigo ?? null, usa: Boolean(enlace?.usado_en > ahora - GUARDA), lugar: (activo && enlace?.lugar) || null }
    })
    return { ...grupo, reservas, personas, estado: comoVaElGrupo(grupo, reservas, personas, ahora) }
  })
  return { hoy, grupos, equipo }
}

const vaTarde = ({ hora, estado }, grupo, ahora) => {
  const salida = momentoSalida(enCostaRica(grupo.primera ?? ahora).fecha, hora ?? "")
  return !estado && Boolean(salida) && ahora > salida + TARDE
}

function comoVaElGrupo(grupo, reservas, personas, ahora) {
  if (!grupo.primera) return "sin_hora"
  if (ahora > grupo.ultima + DESPUES) return "terminado"
  if (reservas.every(({ estado }) => estado)) return reservas.some(({ estado }) => estado === "subio") ? "en_tour" : "nadie"
  const seVe = personas.some(({ lugar }) => lugar?.fresca)
  if (reservas.some((una) => vaTarde(una, grupo, ahora))) return personas.some(({ usa }) => usa) ? "tarde" : seVe ? "en_camino" : "sin_noticias"
  return seVe ? "en_camino" : "por_salir"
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

/** Para el panel: los grupos de hoy en el mapa, y el enlace de cada guía y chofer. */
export async function verMapa(env, ahora) {
  await asegurarEquipo(env, ahora)
  const { hoy, grupos, equipo } = await enLaCalle(env, ahora)
  const enTour = new Set(grupos.flatMap(({ personas }) => personas.filter(({ lugar }) => lugar).map(clave)))
  return {
    hoy, ahora,
    grupos: grupos.map(({ tour, hora, estado, reservas, personas }) => ({
      tour, hora, estado, reservas,
      personas: personas.map(({ tipo, nombre, telefono, enlace, lugar }) => ({ tipo, nombre, telefono: numeroWhatsApp(telefono), enlace, lugar })),
    })),
    equipo: equipo.map((persona) => {
      const { codigo, tipo, nombre, telefono, auto_en, siempre, lugar } = persona
      return { codigo, tipo, nombre, telefono: numeroWhatsApp(telefono), auto: auto_en, siempre, lugar: siempre || enTour.has(clave(persona)) ? lugar : null }
    }),
  }
}

/** Un código nuevo deja sin efecto el anterior: sirve si el enlace llegó a quien no era. */
export async function cambiarEquipo(env, { codigo }, ahora) {
  const { codigos = [] } = (await buscarPersona(env, String(codigo))) ?? {}
  if (codigos.length)
    await env.DB.batch(codigos.flatMap((uno) => ["agente_posiciones", "agente_equipo"].map((tabla) => env.DB.prepare(`DELETE FROM ${tabla} WHERE codigo = ?`).bind(uno))))
  // Sin fila, el mapa le crea un enlace nuevo.
  return verMapa(env, ahora)
}

/** El kayak de mar y el alquiler no van por el manglar. */
const esKayak = (tour) => /kayak|cocal/.test(simplificar(tour ?? "")) && !/\b(sea|mar|alquiler)\b/.test(simplificar(tour ?? ""))

const guardarAjuste = (env, clave, valor, usuario, ahora) =>
  env.DB.prepare("INSERT OR REPLACE INTO agente_ajustes (clave, valor, usuario, cambiado_en) VALUES (?, ?, ?, ?)").bind(clave, valor, usuario, ahora).run()
const ajuste = async (env, clave) => (await env.DB.prepare("SELECT valor FROM agente_ajustes WHERE clave = ?").bind(clave).first())?.valor

/** El enlace del dueño: abre el mapa sin iniciar sesión. Cambiarlo apaga el anterior. */
export async function enlaceDelMapa(env, usuario, ahora, cambiar = false) {
  if (cambiar) await guardarAjuste(env, "enlace_mapa", nuevoEnlace(), usuario, ahora)
  else await env.DB.prepare("INSERT OR IGNORE INTO agente_ajustes (clave, valor, usuario, cambiado_en) VALUES ('enlace_mapa', ?, ?, ?)").bind(nuevoEnlace(), usuario, ahora).run()
  return ajuste(env, "enlace_mapa")
}

/** El código público de Mapbox para la foto satelital: lo pega el dueño y se prueba antes de guardarlo. Vacío la apaga. */
export async function guardarSatelite(env, usuario, ahora, codigo, buscar = fetch) {
  if (codigo) {
    if (codigo.startsWith("sk.")) throw new Aviso("Ese código es secreto y no sirve aquí. Copia el que empieza con pk.")
    if (!/^pk\.[\w-]+\.[\w-]+$/.test(codigo)) throw new Aviso("Ese código no está completo. Debe empezar con pk.")
    const respuesta = await buscar(`https://api.mapbox.com/v4/mapbox.satellite/14/4361/7760.jpg90?access_token=${codigo}`, { headers: { referer: "https://sistemaepiccr.com/" } }).catch(() => null)
    if (!respuesta?.ok) throw new Aviso(respuesta && respuesta.status < 500 ? "Mapbox no aceptó ese código. Cópialo de nuevo." : "Mapbox no respondió. Prueba en un momento.")
  }
  await guardarAjuste(env, "satelite", codigo, usuario, ahora)
  return { satelite: Boolean(codigo) }
}
export const haySatelite = async (env) => Boolean(await ajuste(env, "satelite"))

/** La próxima salida de kayak confirmada, para saber cuándo habrá alguien en el agua. */
async function proximoKayak(env, ahora) {
  const { fecha, hora } = enCostaRica(ahora)
  const { results } = await env.DB.prepare(
    `SELECT r.date AS fecha, r.time AS hora, t.name AS tour FROM reservations r JOIN tours t ON t.id = r.tour_id
     WHERE r.organization_id = ?1 AND r.status = 'confirmed' AND (r.date > ?2 OR (r.date = ?2 AND r.time > ?3)) AND r.date <= ?4 ORDER BY r.date, r.time`,
  )
    .bind(env.ORGANIZACION_ID, fecha, hora, sumarDias(fecha, 60))
    .all()
  return results.find(({ tour }) => esKayak(tour)) ?? null
}

/** Lo que ve quien abre el enlace del dueño: solo nombres, tour y lugar. Ni clientes ni teléfonos. */
async function verEnlaceMapa(env, ahora) {
  const [{ grupos, equipo }, salida, proximo, satelite] = await Promise.all([verMapa(env, ahora), ajuste(env, "salida_kayak"), proximoKayak(env, ahora), ajuste(env, "satelite")])
  const enCurso = grupos.filter(({ estado }) => !["terminado", "nadie", "sin_hora"].includes(estado))
  const personas = equipo.map(({ codigo, nombre, tipo, lugar }) => {
    const grupo = enCurso.find((uno) => uno.personas.some(({ enlace }) => enlace === codigo))
    return { nombre, tipo, lugar, tour: grupo?.tour ?? null, hora: grupo?.hora ?? null, estado: grupo?.estado ?? null, kayak: esKayak(grupo?.tour) }
  })
  return { ahora, personas: personas.filter(({ lugar, kayak }) => lugar || kayak), salida: salida ? JSON.parse(salida) : null, proximo, satelite: satelite || null }
}

const responder = (datos, estado = 200) => Response.json(datos, { status: estado, headers: { "Cache-Control": "no-store" } })

/** Lo que ve un guía o un chofer: solo sus salidas. Las de mañana, solo si el dueño ya las autorizó. */
async function verMisTours(env, persona, ahora) {
  const { hoy, grupos, equipo } = await enLaCalle(env, ahora)
  const manana = sumarDias(hoy, 1)
  const autorizada = await env.DB.prepare("SELECT 1 FROM agente_autorizaciones WHERE fecha = ?").bind(manana).first()
  const mio = ({ personas }) => personas.some((una) => clave(una) === clave(persona))
  const deHoy = grupos.filter(mio)
  const mios = deHoy.filter(({ primera }) => primera)
  const quienes = ({ personas }) => personas.filter((una) => clave(una) !== clave(persona)).map(({ tipo, nombre }) => ({ tipo, nombre }))
  return {
    nombre: primerNombre(persona.nombre), hoy,
    abre: mios.length ? Math.min(...mios.map(({ primera }) => primera)) - ANTES : null,
    cierra: mios.length ? Math.max(...mios.map(({ ultima }) => ultima)) + DESPUES : null,
    auto: persona.auto_en, siempre: Boolean(equipo.find((una) => clave(una) === clave(persona))?.siempre),
    grupos: deHoy.map((grupo) => ({ tour: grupo.tour, hora: grupo.hora, con: quienes(grupo), reservas: grupo.reservas })),
    manana: autorizada
      ? agrupar(await salidas(env, manana)).filter(mio).map((grupo) => ({
          tour: grupo.tour, hora: grupo.hora, con: quienes(grupo),
          reservas: grupo.filas.map((fila) => ({ id: fila.id, hora: fila.time, cliente: fila.cliente, personas: fila.people, hotel: fila.hotel, recogida: fila.pickup_point })),
        }))
      : [],
  }
}

/** Guarda solo el último punto. Quien no aceptó que se vea siempre, solo mientras tiene un tour. */
async function anotarLugar(env, persona, { lat, lng, precision, en, auto = 0 }) {
  if (![lat, lng].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Aviso("El teléfono no dio una ubicación válida.")
  if (auto !== SIEMPRE) {
    const grupos = agrupar(await salidas(env, enCostaRica(en).fecha)).filter(({ primera, personas }) => primera && personas.some((una) => clave(una) === clave(persona)))
    if (!grupos.length || en < Math.min(...grupos.map(({ primera }) => primera)) - ANTES || en > Math.max(...grupos.map(({ ultima }) => ultima)) + DESPUES) return false
  }
  // La app manda en orden lo que no pudo enviar sin señal: una posición vieja no pisa a una nueva.
  await env.DB.prepare(
    `INSERT INTO agente_posiciones (codigo, lat, lng, precision_m, en, auto) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (codigo) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, precision_m = excluded.precision_m, en = excluded.en, auto = excluded.auto WHERE excluded.en >= en`,
  )
    .bind(persona.codigo, lat, lng, Number.isFinite(precision) ? Math.round(precision) : null, en, auto)
    .run()
  return true
}

/** Lo que manda la app del teléfono (Traccar Client) después del permiso único. Siempre se le dice que sí: si no, reintenta sin parar. */
async function recibirDeLaApp(env, peticion, auto, ahora) {
  const datos = new URLSearchParams((await peticion.text()).slice(0, 2000))
  const persona = await buscarPersona(env, datos.get("id") ?? "")
  if (!persona?.nombre) return responder({})
  if ((persona.auto_en ?? 0) < ahora - 5 * MINUTO) await env.DB.prepare("UPDATE agente_equipo SET auto_en = ? WHERE codigo = ?").bind(ahora, persona.codigo).run()
  const en = Math.min(Number(datos.get("timestamp")) * 1000 || ahora, ahora)
  if (datos.get("lat") && datos.get("lon") && en > ahora - (auto === SIEMPRE ? GUARDA : DESPUES))
    await anotarLugar(env, persona, { lat: Number(datos.get("lat")), lng: Number(datos.get("lon")), precision: Number(datos.get("accuracy") ?? NaN), en, auto })
  return responder({})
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
      env.DB.prepare("UPDATE agente_equipo SET usado_en = ? WHERE codigo = ?").bind(ahora, persona.codigo),
    ])
    if (nuevo === "no_llego")
      await empujar(env, {
        titulo: `No llegó: ${una.cliente}, ${una.personas} pax`,
        texto: `${grupo.tour}, ${una.hora}${una.hotel ? `, ${una.hotel}` : ""}. Lo marcó ${persona.nombre}.`, url: "/asistente?mapa", etiqueta: `recogida:${reserva}`,
      })
  }
  return verMisTours(env, persona, ahora)
}

/** La persona dueña de un enlace, con el código que usó. */
async function buscarPersona(env, codigo) {
  const persona = (await leerEquipo(env)).find(({ codigos }) => codigos.includes(codigo))
  return persona && { ...persona, codigo }
}

/** La puerta de los guías y choferes: el código solo da acceso a sus propias salidas. */
export async function atenderGuia(env, peticion, ahora = Date.now()) {
  const url = new URL(peticion.url)
  const codigo = url.pathname.split("/").at(-1)
  // La app queda conectada a una de las dos direcciones: "siempre" es la de quien leyó en su página que se ve también sin tour.
  if (["ubicacion", "siempre"].includes(codigo))
    return peticion.method === "POST"
      ? recibirDeLaApp(env, peticion, codigo === "siempre" ? SIEMPRE : 1, ahora).catch((error) => {
          console.error(JSON.stringify({ evento: "ubicacion:falla", error: String(error).slice(0, 300) }))
          return responder({}, error instanceof Aviso ? 200 : 500)
        })
      : responder({}, 404)
  const persona = await buscarPersona(env, codigo)
  if (!persona?.nombre) return responder({ error: "Este enlace ya no funciona. Pídele uno nuevo a Epic." }, 404)
  try {
    if (peticion.method === "GET") return responder(await verMisTours(env, persona, ahora))
    if (peticion.method !== "POST" || peticion.headers.get("origin") !== url.origin) return responder({ error: "No permitido" }, 403)
    const cuerpo = await peticion.json()
    if (cuerpo.lugar) return responder((await anotarLugar(env, persona, { ...cuerpo.lugar, en: ahora, auto: 0 })) ? { guardada: ahora } : { fuera: true })
    if (cuerpo.reserva) return responder(await marcar(env, persona, cuerpo, ahora))
    await env.DB.prepare("DELETE FROM agente_posiciones WHERE codigo = ?").bind(persona.codigo).run()
    return responder({})
  } catch (error) {
    if (error instanceof Aviso) return responder({ aviso: error.message })
    console.error(JSON.stringify({ evento: "guia:falla", error: String(error?.stack ?? error).slice(0, 800) }))
    return responder({ error: "No se pudo enviar. Inténtalo otra vez." }, 500)
  }
}

/** Cada 5 minutos: avisa una sola vez si alguien sigue esperando, y borra las posiciones viejas. */
export async function vigilarMapa(env, ahora) {
  await asegurarEquipo(env, ahora)
  await env.DB.prepare("DELETE FROM agente_posiciones WHERE en < CASE auto WHEN 2 THEN ? ELSE ? END").bind(ahora - GUARDA, ahora - DESPUES).run()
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

/** La puerta del enlace del dueño. Solo deja ver el mapa y corregir de dónde salen los kayaks. */
export async function atenderEnlaceMapa(env, peticion, ahora = Date.now()) {
  const url = new URL(peticion.url)
  const codigo = await ajuste(env, "enlace_mapa")
  if (!codigo || url.pathname.split("/").at(-1) !== codigo) return responder({ error: "Este enlace ya no funciona. Copia el nuevo en Epic, en Agente, Mapa." }, 404)
  if (peticion.method === "GET") return responder(await verEnlaceMapa(env, ahora))
  if (peticion.method !== "POST" || peticion.headers.get("origin") !== url.origin) return responder({ error: "No permitido" }, 403)
  const { lat, lng } = (await peticion.json().catch(() => ({}))).salida ?? {}
  if (!(lat > 9.42 && lat < 9.47 && lng > -84.2 && lng < -84.15)) return responder({ error: "Ese punto queda lejos de El Cocal." }, 400)
  await guardarAjuste(env, "salida_kayak", JSON.stringify({ lat, lng }), "enlace del mapa", ahora)
  return responder(await verEnlaceMapa(env, ahora))
}
