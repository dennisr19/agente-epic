// Une el agente en un solo archivo, `dist/entrada.js`, que se publica junto al `worker.js` de Epic.
import { build, transform } from "esbuild"
import { readFile } from "node:fs/promises"

const texto = {
  name: "texto",
  setup(construccion) {
    construccion.onResolve({ filter: /^texto:/ }, ({ path }) => ({ path: new URL(path.slice(6), new URL("../src/", import.meta.url)).pathname, namespace: "texto" }))
    construccion.onLoad({ filter: /./, namespace: "texto" }, async ({ path }) => ({
      contents: path.endsWith(".html") ? await readFile(path, "utf8") : (await transform(await readFile(path, "utf8"), { loader: path.endsWith(".css") ? "css" : "js", minify: true, charset: "utf8" })).code,
      loader: "text",
    }))
  },
}

await build({
  entryPoints: [new URL("../src/entrada.js", import.meta.url).pathname],
  outfile: new URL("../dist/entrada.js", import.meta.url).pathname,
  bundle: true,
  minify: true,
  format: "esm",
  charset: "utf8",
  external: ["./worker.js"],
  plugins: [texto],
})
