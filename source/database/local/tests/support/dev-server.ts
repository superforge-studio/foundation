import { createServer } from "vite"
import { holdLocalDatabase } from "../../hold.ts"

// A dev server with nothing but what holds its checkout's Postgres
// (hold.ts), which answers every request. server.test.ts runs it in a
// folder that stands in for a checkout, and ends it by closing its stdin.

const server = await createServer({
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true },
    server: { host: "127.0.0.1", hmr: false, watch: null },
    plugins: [
        holdLocalDatabase(),
        {
            name: "answers",
            configureServer: ({ middlewares }) => {
                middlewares.use((_request, response) => {
                    response.end("answered")
                })
            }
        }
    ]
})
await server.listen()
console.info(server.resolvedUrls?.local[0])

process.stdin.resume()
process.stdin.once("end", () => server.close())
