import { randomUUID } from "node:crypto"
import { inject, onTestFinished } from "vitest"
import { connect } from "../.."
import { databaseUrl, onServer, quoted, runDatabaseName } from "./server"

/**
 * A database of the test's own, with every migration applied: a copy of
 * the run's template (setup.ts), dropped when the test finishes. For
 * testing code that queries the database on real rows, as a route sees it
 * through `context.var.database`. Call it inside a test.
 */
export async function testDatabase() {
    const made = makeDatabase(newDatabaseName(), inject("database_template"))
    // Registered before the copy starts, not once it's made: vitest moves on
    // from a test that times out while its copy runs on, and when this
    // waited for the copy, each such test left one more running and a
    // database never dropped, until a Mac had hundreds and ran out of files
    onTestFinished(() => made.drop())
    return await made.database
}

/** A name for a database of this run's own, which no other has. */
export function newDatabaseName() {
    return runDatabaseName(
        inject("database_run"),
        randomUUID().replaceAll("-", "")
    )
}

/**
 * Makes the database `name`, a copy of `template`, and a pool of two
 * connections to it, `database`, once it's made. `drop()` drops it, and can
 * be called while it's still being made: it stops the create, and waits for
 * it to be gone, so it can't finish after the drop. `testDatabase()` is
 * this in a test.
 */
export function makeDatabase(name: string, template: string) {
    let dropping = false
    let creating = true
    const created = onServer(async (client) => {
        if (dropping) {
            throw new Error(`${name} was dropped before it was made`)
        }
        // A copy of the template's files, a file at a time. The default,
        // WAL_LOG, copies through Postgres's buffers instead, which is no
        // faster for a template this small, and holds a thousand files open
        // until it's done.
        await client.query(
            `create database ${quoted(name)} template ${quoted(template)} strategy file_copy`
        )
    }, name).finally(() => {
        creating = false
    })
    // Two connections are plenty for one test, and keep a run's tests in
    // parallel under the server's limit
    const database = created.then(() => connect(databaseUrl(name), 2))

    async function drop() {
        dropping = true
        if (creating) {
            // Its connection is named for it (`onServer`), and ending it ends
            // the create, which Postgres rolls back, its files with it.
            // Waiting for it to be gone means it's finished one way or the
            // other before the drop below.
            await onServer((client) =>
                client.query(
                    "select pg_terminate_backend(pid, 10000) from pg_stat_activity where application_name = $1",
                    [name]
                )
            )
        }
        const pool = await database.catch(() => undefined)
        await pool?.$client.end()
        await onServer((client) =>
            client.query(`drop database if exists ${quoted(name)} with (force)`)
        )
    }

    return { database, drop }
}
