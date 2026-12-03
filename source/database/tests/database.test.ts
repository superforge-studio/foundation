import { setTimeout as sleep } from "node:timers/promises"
import pg from "pg"
import { expect, inject, test } from "vitest"
import { z } from "zod"
import { makeDatabase, newDatabaseName } from "./support/database"
import {
    databaseUrl,
    dropLeftovers,
    onServer,
    quoted,
    runDatabaseName
} from "./support/server"

// What a test's database leaves behind: nothing, even when the test ends
// while it's still being made, as one that times out does, and the next run
// drops whatever a run that was stopped left.

const count_row = z.object({ count: z.number() })

async function count(query: string, parameters: unknown[]) {
    const { rows } = await onServer((client) => client.query(query, parameters))
    return count_row.parse(rows[0]).count
}

const exists = (name: string) =>
    count("select count(*)::int as count from pg_database where datname = $1", [
        name
    ])

const connected = (name: string) =>
    count(
        "select count(*)::int as count from pg_stat_activity where application_name = $1",
        [name]
    )

test("a database made is dropped, connections and all", async () => {
    const name = newDatabaseName()
    const made = makeDatabase(name, inject("database_template"))
    const database = await made.database
    await database.execute("select 1")

    await made.drop()
    expect(await exists(name)).toBe(0)
})

test("one dropped while it's being made never is, and its create is gone", async () => {
    // A template of the test's own, held so a create from it waits, as one
    // on a busy machine runs on past its test's end
    const template = newDatabaseName()
    await onServer((client) =>
        client.query(`create database ${quoted(template)}`)
    )
    const holder = new pg.Client({ connectionString: databaseUrl("postgres") })
    await holder.connect()
    try {
        await holder.query("begin")
        await holder.query(
            `comment on database ${quoted(template)} is 'held by a test'`
        )

        const name = newDatabaseName()
        const made = makeDatabase(name, template)
        const failed = made.database.then(
            () => false,
            () => true
        )
        await expect
            .poll(() =>
                count(
                    "select count(*)::int as count from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'",
                    [name]
                )
            )
            .toBe(1)

        await made.drop()
        expect(await connected(name)).toBe(0)
        expect(await failed).toBe(true)

        // Nothing waits on the template to finish it
        await holder.query("rollback")
        await sleep(200)
        expect(await exists(name)).toBe(0)
    } finally {
        await holder.end()
        await onServer((client) =>
            client.query(
                `drop database if exists ${quoted(template)} with (force)`
            )
        )
    }
})

test("leftovers of runs no longer running are dropped, and a running run's kept", async () => {
    // A process ID no system gives out, and a name runs gave their
    // databases before they were named for their run
    const stopped = runDatabaseName(9_999_999, "template")
    const older = "app_test_0f8e2b7c1d9a4e6f8b3c5d7e9f1a2b4c"
    const running = newDatabaseName()
    for (const name of [stopped, older, running]) {
        await onServer((client) =>
            client.query(`create database ${quoted(name)}`)
        )
    }

    await dropLeftovers()
    expect(await exists(stopped)).toBe(0)
    expect(await exists(older)).toBe(0)
    expect(await exists(running)).toBe(1)

    await onServer((client) =>
        client.query(`drop database ${quoted(running)} with (force)`)
    )
})
