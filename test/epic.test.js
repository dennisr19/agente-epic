import assert from "node:assert/strict"
import test from "node:test"
import { ajustes, conAgente, sinAgente } from "../src/epic.js"
import { verIngresadas, verOrigen } from "../src/panel/ingresadas.js"
import { preparar } from "./base.js"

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

test("anota quién ingresó una reserva en el formulario de Epic", async () => {
  const { base, env } = preparar()
  base.exec(`INSERT INTO "user" VALUES ('u1','Ana Mora','ana@epic.test','org_epic_ops')`)
  const guardar = (id, creada) => base.prepare("INSERT INTO reservations (id, organization_id, code, date, customer_name, people, tour_id, created_at) VALUES (?, 'org_epic_ops', ?, '2027-02-01', 'Huésped', 2, 't1', ?)").run(id, `T${id}`, creada)
  guardar("res_vieja", Date.now() - 60_000)
  const epic = {
    async fetch(peticion) {
      if (new URL(peticion.url).pathname === "/api/auth/get-session")
        return Response.json(peticion.headers.get("cookie") === "s=1" ? { user: { email: "ana@epic.test", organizationId: "org_epic_ops" } } : null)
      await peticion.text()
      for (const id of ["res_nueva", "res_hotel_1"]) guardar(id, Math.floor(Date.now() / 1000) * 1000)
      return new Response(null, { status: 303 })
    },
  }
  const enviar = async (cookie) => {
    const espera = []
    await conAgente(epic).fetch(new Request("https://epic.test/reservas/nueva", { method: "POST", body: "x", headers: { cookie } }), { DB: env.DB }, { waitUntil: (promesa) => espera.push(promesa) })
    await Promise.all(espera)
    return base.prepare("SELECT reserva_id, usuario FROM agente_autores").all().map((fila) => ({ ...fila }))
  }
  assert.deepEqual(await enviar("s=1"), [{ reserva_id: "res_nueva", usuario: "ana@epic.test" }])
  const { reservas } = await verIngresadas({ ...env, ORGANIZACION_ID: "org_epic_ops" })
  const ver = (id) => reservas.find((fila) => fila.id === id)
  assert.deepEqual([ver("res_nueva").quien, ver("res_nueva").medio, ver("res_vieja").quien, reservas.at(-1).id], ["Ana Mora", "epic", null, "res_vieja"])
  const origen = async (busca) => { const { quien, medio, cuando } = await verOrigen({ ...env, ORGANIZACION_ID: "org_epic_ops" }, busca); return [quien, medio, cuando > 0] }
  assert.deepEqual(await origen({ id: "res_nueva" }), ["Ana Mora", "epic", true])
  assert.deepEqual(await origen({ id: "res_vieja" }), [null, "epic", true])
  base.exec("DELETE FROM agente_autores; DELETE FROM reservations")
  assert.deepEqual(await enviar("otra"), [])
})

test("si Epic ya trae el agente, no se pone dos veces", () => {
  const original = { fetch() {}, scheduled() {} }
  assert.equal(sinAgente(original), original)
  assert.equal(sinAgente(conAgente(original)), original)
})
