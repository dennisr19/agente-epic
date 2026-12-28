/** Lo mismo que hace Epic al guardar: avisar a su caché que las reservas y los catálogos cambiaron. */
export async function refrescar(env) {
  const version = globalThis.process?.env?.OPEN_NEXT_BUILD_ID
  if (!env.CACHE || !version) return
  await Promise.all(
    ["reservations", "catalogs"].map((etiqueta) =>
      env.CACHE.put(`${version}/${etiqueta}:${env.ORGANIZACION_ID}`, String(Date.now())),
    ),
  )
}
