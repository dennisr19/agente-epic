import { enDoce } from "./tiempo.js"

// Avisos al teléfono (Web Push): el texto va cifrado para cada aparato, RFC 8291 y RFC 8292.
const CLAVE = "llaves_avisos"
const CURVA = { name: "ECDSA", namedCurve: "P-256" }
/** Solo los servicios de avisos de Apple, Google, Mozilla y Microsoft: a otra dirección no se le envía nada. */
const SERVICIOS = /^(web\.push\.apple\.com|fcm\.googleapis\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*notify\.windows\.com)$/

const letras = new TextEncoder()
const a64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const de64 = (valor) => Uint8Array.from(atob(valor.replace(/-/g, "+").replace(/_/g, "/")), (letra) => letra.charCodeAt(0))
const unir = (...partes) => {
  const todo = new Uint8Array(partes.reduce((suma, { length }) => suma + length, 0))
  let lugar = 0
  for (const parte of partes) {
    todo.set(parte, lugar)
    lugar += parte.length
  }
  return todo
}

/** Las llaves con las que Epic firma sus avisos. Se crean solas la primera vez y no salen del servidor. */
async function llaves(env) {
  const leer = async () => (await env.DB.prepare("SELECT valor FROM agente_ajustes WHERE clave = ?").bind(CLAVE).first())?.valor
  let guardada = await leer()
  if (!guardada) {
    const { privateKey } = await crypto.subtle.generateKey(CURVA, true, ["sign", "verify"])
    const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", privateKey)
    await env.DB.prepare("INSERT OR IGNORE INTO agente_ajustes (clave, valor, usuario, cambiado_en) VALUES (?, ?, 'agente', ?)")
      .bind(CLAVE, JSON.stringify({ kty, crv, x, y, d }), Date.now())
      .run()
    guardada = await leer()
  }
  const jwk = JSON.parse(guardada)
  return { jwk, publica: a64(unir([4], de64(jwk.x), de64(jwk.y))) }
}

export const llavePublica = async (env) => (await llaves(env)).publica

async function firmar({ jwk, publica }, destino, ahora) {
  const llave = await crypto.subtle.importKey("jwk", jwk, CURVA, false, ["sign"])
  const parte = (valor) => a64(letras.encode(JSON.stringify(valor)))
  const cuerpo = `${parte({ typ: "JWT", alg: "ES256" })}.${parte({ aud: new URL(destino).origin, exp: Math.floor(ahora / 1000) + 12 * 3600, sub: "https://sistemaepiccr.com" })}`
  const firma = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, llave, letras.encode(cuerpo))
  return `vapid t=${cuerpo}.${a64(firma)}, k=${publica}`
}

async function derivar(sal, secreto, info, largo) {
  const llave = await crypto.subtle.importKey("raw", secreto, "HKDF", false, ["deriveBits"])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: sal, info }, llave, largo * 8))
}

export async function cifrar(mensaje, { p256dh, auth }) {
  const suya = de64(p256dh)
  const par = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])
  const mia = new Uint8Array(await crypto.subtle.exportKey("raw", par.publicKey))
  const publica = await crypto.subtle.importKey("raw", suya, { name: "ECDH", namedCurve: "P-256" }, false, [])
  const compartido = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: publica }, par.privateKey, 256))
  const base = await derivar(de64(auth), compartido, unir(letras.encode("WebPush: info\0"), suya, mia), 32)
  const sal = crypto.getRandomValues(new Uint8Array(16))
  const llave = await crypto.subtle.importKey("raw", await derivar(sal, base, letras.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"])
  const iv = await derivar(sal, base, letras.encode("Content-Encoding: nonce\0"), 12)
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, llave, unir(letras.encode(mensaje), [2])))
  return unir(sal, [0, 0, 16, 0], [mia.length], mia, cifrado)
}

async function enviar(env, firma, aparato, aviso) {
  const respuesta = await fetch(aparato.endpoint, {
    method: "POST",
    headers: {
      Authorization: await firmar(firma, aparato.endpoint, Date.now()),
      "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high",
    },
    body: await cifrar(JSON.stringify({ ...aviso, titulo: enDoce(aviso.titulo), texto: enDoce(aviso.texto) }), aparato),
    signal: AbortSignal.timeout(10_000),
  })
  // La persona quitó el permiso o borró la app: ese aparato ya no existe.
  if (respuesta.status === 404 || respuesta.status === 410) await quitarAparato(env, aparato.endpoint)
  if (!respuesta.ok) throw new Error(`Aviso HTTP ${respuesta.status} ${(await respuesta.text()).slice(0, 120)}`)
}

/** Manda un aviso a cada aparato de la consulta. Nunca detiene lo que lo llama: el correo sigue saliendo aparte. */
async function repartir(env, consulta, avisoDe) {
  try {
    const { results } = await consulta.all()
    if (!results.length) return 0
    const firma = await llaves(env)
    const envios = await Promise.allSettled(results.map((aparato) => enviar(env, firma, aparato, avisoDe(aparato))))
    for (const { reason } of envios) if (reason) console.error(JSON.stringify({ evento: "aviso:falla", error: String(reason) }))
    return envios.filter(({ status }) => status === "fulfilled").length
  } catch (error) {
    console.error(JSON.stringify({ evento: "aviso:falla", error: String(error) }))
    return 0
  }
}

/** Suena en los aparatos con avisos activos, mientras la persona siga en Epic. */
export const empujar = (env, aviso, endpoint = null) =>
  repartir(env, env.DB.prepare(`SELECT * FROM agente_aparatos a WHERE (?1 IS NULL OR endpoint = ?1) AND EXISTS (SELECT 1 FROM "user" u WHERE u.email = a.usuario)`).bind(endpoint), () => aviso)

const enlaceDe = (hotel, codigo) => `/h/${(hotel ?? "reservas").normalize("NFD").toLowerCase().replace(/[^a-z0-9 ]/g, "").trim().replace(/ +/g, "-") || "hotel"}/${codigo}`
const APARATOS_HOTEL = `SELECT a.*, h.name AS hotel FROM agente_aparatos_hotel a JOIN agente_enlaces e ON e.codigo = a.codigo AND e.activo = 1
  LEFT JOIN hotels h ON h.id = e.hotel_id`

/** Le avisa a quien mandó una reserva: los aparatos de su hotel o, si entró por el enlace general, solo el que la envió. El aviso abre esa reserva. */
export const avisarAlHotel = (env, { id, hotel_id }, aviso) =>
  repartir(
    env,
    env.DB.prepare(`${APARATOS_HOTEL} WHERE e.hotel_id = ?1 OR a.aparato = (SELECT p.aparato FROM agente_pedidos p WHERE p.reserva_id = ?2 AND p.codigo = a.codigo)`).bind(hotel_id, id),
    ({ codigo, hotel }) => ({ ...aviso, toques: 3, url: `${enlaceDe(hotel, codigo)}?reserva=${encodeURIComponent(id)}` }),
  )

/** El primer aviso, para comprobar que ese aparato de verdad los recibe. */
export const estrenarAparatoHotel = (env, endpoint, aviso) =>
  repartir(env, env.DB.prepare(`${APARATOS_HOTEL} WHERE a.endpoint = ?`).bind(endpoint), ({ codigo, hotel }) => ({ ...aviso, url: enlaceDe(hotel, codigo) }))

/** Lo que manda un hotel suena tres veces. Sale un solo mensaje: el teléfono repite el sonido, así nunca llegan tres iguales. */
export const timbrar = (env, aviso) => empujar(env, { ...aviso, toques: 3 })

/** A quién le suenan los avisos, y en cuántos aparatos. */
export const quienesSuenan = async (env) =>
  (await env.DB.prepare(`SELECT u.name AS nombre, count(*) AS aparatos FROM agente_aparatos a JOIN "user" u ON u.email = a.usuario GROUP BY u.email ORDER BY u.name`).all()).results

export const quitarAparato = (env, endpoint) =>
  env.DB.batch(["agente_aparatos", "agente_aparatos_hotel"].map((tabla) => env.DB.prepare(`DELETE FROM ${tabla} WHERE endpoint = ?`).bind(String(endpoint))))

/** La dirección del aparato, o `null` si sus datos no sirven. */
function direccion({ endpoint, keys } = {}) {
  let destino
  try {
    destino = new URL(endpoint)
    if (de64(keys.p256dh).length !== 65 || de64(keys.auth).length !== 16) return null
  } catch {
    return null
  }
  return destino.protocol !== "https:" || destino.port || !SERVICIOS.test(destino.hostname) ? null : destino.href
}

/** Devuelve si ese aparato es nuevo, o `null` si sus datos no sirven. */
export async function guardarAparato(env, suscripcion, usuario, ahora) {
  const endpoint = direccion(suscripcion)
  if (!endpoint) return null
  const { keys } = suscripcion
  const previo = await env.DB.prepare("SELECT usuario FROM agente_aparatos WHERE endpoint = ?").bind(endpoint).first()
  await env.DB.prepare("INSERT OR REPLACE INTO agente_aparatos (endpoint, usuario, p256dh, auth, creado_en) VALUES (?, ?, ?, ?, ?)")
    .bind(endpoint, usuario, keys.p256dh, keys.auth, ahora)
    .run()
  return { nuevo: previo?.usuario !== usuario, endpoint }
}

/** Lo mismo desde el enlace de un hotel. Se quedan los últimos 30 aparatos de cada enlace, o 500 en el general. */
export async function guardarAparatoHotel(env, suscripcion, { codigo, aparato }, recepcionista, ahora) {
  const endpoint = direccion(suscripcion)
  if (!endpoint) return null
  const { keys } = suscripcion
  const previo = await env.DB.prepare("SELECT codigo FROM agente_aparatos_hotel WHERE endpoint = ?").bind(endpoint).first()
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO agente_aparatos_hotel (endpoint, codigo, recepcionista, p256dh, auth, creado_en, aparato) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(endpoint, codigo, recepcionista, keys.p256dh, keys.auth, ahora, aparato ?? null),
    env.DB.prepare("DELETE FROM agente_aparatos_hotel WHERE codigo = ?1 AND endpoint NOT IN (SELECT endpoint FROM agente_aparatos_hotel WHERE codigo = ?1 ORDER BY creado_en DESC, rowid DESC LIMIT ?2)")
      .bind(codigo, aparato ? 500 : 30),
  ])
  return { nuevo: previo?.codigo !== codigo, endpoint }
}
