import pg from "pg"
import { createServer } from "vite"
import { holdLocalDatabase } from "../../hold.ts"
import { localDatabaseUrl } from "../../index.ts"

// A dev server with nothing but what holds its checkout's Postgres
// (hold.ts), which answers every request with whether Postgres is up as it
// gets there. server.test.ts runs it in a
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
                    isUp().then((up) => response.end(up ? "up" : "down"))
                })
            }
        }
    ]
})
async function isUp() {
    const client = new pg.Client(localDatabaseUrl())
    try {
        await client.connect()
        await client.end()
        return true
    } catch {
        // What the test asks about
        return false
    }
}

await server.listen()
console.info(server.resolvedUrls?.local[0])

process.stdin.resume()
process.stdin.once("end", () => server.close())
