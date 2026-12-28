// El ícono de Epic en la pantalla de inicio. El iPhone solo acepta PNG, y dibujarlo evita guardar un archivo binario.
const NOCHE = [12, 10, 9]
const LIMA = [187, 244, 81]
const TINTA = [26, 36, 5]

/** Qué tan dentro queda el punto de cada forma de la brújula, en un lienzo de 100 por 100. */
function color(x, y) {
  const [dx, dy] = [x - 50, y - 50]
  const radio = Math.hypot(dx, dy)
  if (radio > 38) return NOCHE
  if (Math.abs(radio - 21) < 2.2) return TINTA
  // La aguja: un rombo largo girado 45 grados.
  const [largo, ancho] = [(dx - dy) / Math.SQRT2, (dx + dy) / Math.SQRT2]
  return Math.abs(largo) / 15 + Math.abs(ancho) / 6 < 1 ? TINTA : LIMA
}

const TABLA = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n
})
function trozo(tipo, datos) {
  const salida = new Uint8Array(datos.length + 12)
  const vista = new DataView(salida.buffer)
  vista.setUint32(0, datos.length)
  salida.set(new TextEncoder().encode(tipo), 4)
  salida.set(datos, 8)
  let crc = 0xffffffff
  for (const byte of salida.subarray(4, -4)) crc = TABLA[(crc ^ byte) & 255] ^ (crc >>> 8)
  vista.setUint32(datos.length + 8, ~crc >>> 0)
  return salida
}

export async function dibujarIcono(lado) {
  const filas = new Uint8Array(lado * (lado * 3 + 1))
  const muestras = [1 / 6, 1 / 2, 5 / 6]
  const punto = (x, y) => color((x * 100) / lado, (y * 100) / lado)
  for (let y = 0; y < lado; y++)
    for (let x = 0; x < lado; x++) {
      const lugar = y * (lado * 3 + 1) + 1 + x * 3
      const esquina = punto(x, y)
      if (esquina === punto(x + 1, y) && esquina === punto(x, y + 1) && esquina === punto(x + 1, y + 1)) {
        filas.set(esquina, lugar)
        continue
      }
      // Solo en los bordes se mezclan los colores, para que no se vean dientes.
      const suma = [0, 0, 0]
      for (const sy of muestras) for (const sx of muestras) punto(x + sx, y + sy).forEach((valor, i) => (suma[i] += valor))
      filas.set(suma.map((valor) => Math.round(valor / 9)), lugar)
    }
  const cabeza = new Uint8Array(13)
  const vista = new DataView(cabeza.buffer)
  vista.setUint32(0, lado)
  vista.setUint32(4, lado)
  cabeza.set([8, 2], 8)
  const datos = new Uint8Array(await new Response(new Blob([filas]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer())
  return new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), trozo("IHDR", cabeza), trozo("IDAT", datos), trozo("IEND", new Uint8Array(0))])
}
