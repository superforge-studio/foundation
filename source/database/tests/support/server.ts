import pg from "pg"
import { z } from "zod"
import { localDatabaseUrl } from "../../local"

// The Postgres server the tests make their databases on: this checkout's
// own (source/database/local/), which setup.ts starts, here and in CI alike.

/** The URL of a database on it. */
export function databaseUrl(name: string) {
    return localDatabaseUrl(name)
}

/**
 * Runs `work` on a connection to the server's own database, for what can't
 * run inside the database it changes: creating and dropping databases. The
 * connection is called `name` in `pg_stat_activity`, its
 * `application_name`, for a statement on it that may need stopping.
 */
export async function onServer<Result>(
    work: (client: pg.Client) => Promise<Result>,
    name = "app tests"
) {
    const client = new pg.Client({
        connectionString: databaseUrl("postgres"),
        application_name: name,
        // A statement whose run has gone, stopped or crashed, stops within
        // a second, rather than running on for no one: Postgres otherwise
        // only finds out once it answers
        options: "-c client_connection_check_interval=1000"
    })
    // Stopping a statement (database.ts) may end the connection between
    // statements, which a client with nothing listening would throw on.
    // One that ends during a statement fails the statement.
    client.on("error", () => {})
    await client.connect()
    try {
        return await work(client)
    } finally {
        await client.end()
    }
}

/**
 * The name of a database a run of the tests makes: `app_test_<run>_<what>`,
 * where the run is its main process's ID, so a later run can tell one whose
 * run is no longer running, and drop it (`dropLeftovers()`).
 */
export function runDatabaseName(run: number, what: string) {
    return `app_test_${run}_${what}`
}

/**
 * Drops the databases of runs that are no longer running, which a run
 * stopped partway, or whose tests' hooks timed out, leaves behind, and any
 * other `app_test_` database, as runs named them before they were named for
 * their run. Every run does this as it starts (setup.ts).
 */
export async function dropLeftovers() {
    await onServer(async (client) => {
        const { rows } = await client.query(
            "select datname as name from pg_database where datname ~ '^app_test_[a-z0-9_]+$'"
        )
        for (const { name } of z.array(name_row).parse(rows)) {
            const run = /^app_test_(\d+)_[a-z0-9]+$/.exec(name)?.[1]
            if (run === undefined || !isRunning(Number(run))) {
                await client.query(
                    `drop database if exists ${quoted(name)} with (force)`
                )
            }
        }
    })
}

const name_row = z.object({ name: z.string() })

// Signal 0 only checks the process is there, and one of another user's
// refuses it
function isRunning(pid: number) {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        return (
            error instanceof Error && "code" in error && error.code === "EPERM"
        )
    }
}

/** A database's name, quoted for SQL. Only ever one the tests made. */
export function quoted(name: string) {
    if (!/^[a-z0-9_]+$/.test(name)) {
        throw new Error(`Not a test database's name: ${name}`)
    }
    return `"${name}"`
}
