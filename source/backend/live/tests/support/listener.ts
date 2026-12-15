import pg from "pg"
import { onTestFinished } from "vitest"
import type { Database } from "@/database"
import { LiveListener } from "../../listener"

/**
 * A listener on a test's own database, as the server has one on its own
 * (`appLive()`), stopped when the test finishes. It connects only once a
 * stream subscribes, so a test that never opens one holds no connection.
 * `testApi()` puts one on `context.var.live`.
 */
export function testLive(database: Database) {
    // Drizzle keeps the pool it was made with as `$client`, which its
    // database's type leaves out
    const pool: unknown = Reflect.get(database, "$client")
    if (!(pool instanceof pg.Pool) || !pool.options.connectionString) {
        throw new Error("testLive takes a test's database, not a transaction")
    }
    const listener = new LiveListener(pool.options.connectionString)
    onTestFinished(() => listener.close())
    return listener
}
