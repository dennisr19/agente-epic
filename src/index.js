import { avisarPendientes } from "./avisos.js"
import { avisarClientes, leerGmail } from "./espera.js"
import { avisarPedidos } from "./hoteles.js"
import { insistir } from "./insistir.js"
import { avisarSolicitudes } from "./solicitudes.js"
import { vigilarMapa } from "./mapa.js"
import { avisarErrores, cerrarSemana } from "./manana.js"
import { avisarNoche, enviarGuias, prepararNoche } from "./operacion.js"
import { procesarCorreos } from "./reservas.js"
import { confirmarSolo, responderSolo } from "./responder.js"

const BLOQUEO = 10 * 60 * 1000

const tareas = {
  importarCorreos: leerGmail, procesarCorreos, confirmarSolo, responderSolo, avisarClientes, avisarPendientes, avisarPedidos, avisarSolicitudes, insistir, vigilarMapa, prepararNoche, enviarGuias, avisarNoche, avisarErrores, cerrarSemana,
}

/** Una tarea que falla no detiene a las demás: queda en el registro y se reintenta. */
export async function trabajar(env, ahora = Date.now()) {
  const turno = await env.DB.prepare(
    `INSERT INTO agente_bloqueo (id, vence_en) VALUES (1, ?1)
     ON CONFLICT (id) DO UPDATE SET vence_en = ?1 WHERE vence_en < ?2 RETURNING id`,
  )
    .bind(ahora + BLOQUEO, ahora)
    .first()
  if (!turno) return []
  const fallas = []
  try {
    for (const [nombre, tarea] of Object.entries(tareas)) {
      try {
        await tarea(env, ahora, fallas)
      } catch (error) {
        fallas.push(nombre)
        console.error(JSON.stringify({ evento: "agente:falla", tarea: nombre, error: String(error) }))
      }
    }
  } finally {
    await env.DB.prepare("UPDATE agente_bloqueo SET vence_en = 0 WHERE id = 1").run()
  }
  return fallas
}

export default {
  async scheduled(_evento, env) {
    const fallas = await trabajar(env)
    if (fallas.length) throw new Error(`Fallaron: ${fallas.join(", ")}`)
  },
  fetch: () => new Response(null, { status: 404 }),
}
