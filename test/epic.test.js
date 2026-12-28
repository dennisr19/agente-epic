import assert from "node:assert/strict"
import test from "node:test"
import { ajustes, conAgente } from "../src/epic.js"

const minuto = (valor) => ({ scheduledTime: Date.UTC(2026, 11, 28, 20, valor) })

test("conserva las páginas de Epic y corre el agente cada 5 minutos aunque falle la tarea de Epic", async () => {
  let turnos = 0
  let propias = 0
  const DB = {
    prepare: () => ({
      bind: () => ({
        first: async () => {
          turnos++
          return null
        },
      }),
    }),
  }
  const epic = {
    fetch: async () => Response.json("página"),
    scheduled: async () => {
      propias++
      throw new Error("Recepcionista HTTP 500")
    },
  }
  const worker = conAgente(epic)
  assert.equal(await (await worker.fetch(new Request("https://epic.test/api/export"), {}, {})).json(), "página")
  await assert.rejects(worker.scheduled(minuto(11), { DB }, {}), /Recepcionista/)
  assert.equal(turnos, 0)
  await assert.rejects(worker.scheduled(minuto(15), { DB }, {}), /Recepcionista/)
  assert.deepEqual([turnos, propias], [1, 2])
})

test("no pasa WhatsApp al agente mientras esté en modo de prueba", () => {
  const env = { RECEPTION_WHATSAPP_TOKEN: "x", RESEND_API_KEY: "r" }
  assert.equal(ajustes(env).RESEND_API_KEY, "r")
  const conectado = (cambios) => Object.keys(ajustes({ ...env, ...cambios })).some((nombre) => nombre.startsWith("WHATSAPP"))
  assert.ok(!conectado({}))
  assert.ok(!conectado({ RECEPTION_WHATSAPP_MODE: "live", RECEPTION_WHATSAPP_PHONE_ID: "1414005261806198" }))
  assert.ok(conectado({ RECEPTION_WHATSAPP_MODE: "live", RECEPTION_WHATSAPP_PHONE_ID: "2" }))
})
