import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { enDoce } from "../src/tiempo.js"

test("toda hora se lee con a. m. o p. m. y lo que ya lo dice queda igual", () => {
  assert.equal(enDoce("Sale a las 08:20 y 12:00, o 17:30."), "Sale a las 8:20 a. m. y 12:00 p. m., o 5:30 p. m.")
  assert.equal(enDoce("Consulta las 10:00: ese tour"), "Consulta las 10:00 a. m.: ese tour")
  assert.equal(enDoce("00:15"), "12:15 a. m.")
  for (const igual of ["Salida 7:30 a. m.", "at 10:40 AM", "12:00 p. m.", "2026-12-31T19:52:10Z", "1:07:30", ""]) assert.equal(enDoce(igual), igual)
  assert.equal(enDoce(undefined), undefined)
})

test("la página usa la misma regla que los avisos", async () => {
  const pagina = await readFile(new URL("../web/reloj.js", import.meta.url), "utf8")
  const servidor = await readFile(new URL("../src/tiempo.js", import.meta.url), "utf8")
  const regla = /\/\(\^\|\[\^\\d:\.\]\).*?\/gi/
  assert.equal(regla.exec(pagina)[0], regla.exec(servidor)[0])
})
