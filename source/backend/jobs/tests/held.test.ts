import { setTimeout as sleep } from "node:timers/promises"
import { DBOS } from "@dbos-inc/dbos-sdk"
import {
    afterAll,
    beforeAll,
    beforeEach,
    expect,
    inject,
    test,
    vi
} from "vitest"
import { testApi } from "@/backend/tests/support/api"
import {
    dbosWorkflows,
    startWorkflows,
    stopWorkflows
} from "@/backend/workflows/engine"
import type { WorkflowDependencies } from "@/backend/workflows/process"
import { connect } from "@/database"
import { job_requests } from "@/database/schema"
import { Storage } from "@/database/storage"
import { newDatabaseName } from "@/database/tests/support/database"
import { databaseUrl, onServer, quoted } from "@/database/tests/support/server"
import { memoryStore } from "@/database/tests/support/storage"
import {
    approve,
    heldBy,
    owner,
    sampleJobs,
    seenOn,
    send,
    start
} from "./support/jobs"

// Nothing held ever starts by itself, on DBOS itself, in real time: not
// when what was asked gets old, not when the limit goes up, not when the
// server restarts, and not when a run from before the app had approvals
// is waiting to be run again. Then a person presses Approve, and it runs,
// once, through another restart. DBOS is one per process, so this file has
// a worker of its own (vitest.config.ts, `ISOLATED`).

const name = newDatabaseName()
const url = databaseUrl(name)
const database = connect(url, 2)

beforeAll(async () => {
    await onServer((client) =>
        client.query(
            `create database ${quoted(name)} template ${quoted(inject("database_template"))}`
        )
    )
})

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "error").mockImplementation(() => {})
})

afterAll(async () => {
    await stopWorkflows()
    await database.$client.end()
    await onServer((client) =>
        client.query(`drop database ${quoted(name)} with (force)`)
    )
})

// Long enough for DBOS to have picked up anything on a queue, which it
// looks at each second
const LONG_ENOUGH = 2500

test("nothing held starts until a person approves it, then it runs once", {
    timeout: 60_000
}, async () => {
    const setup = await testApi({ database, workflows: dbosWorkflows })
    const { world, jobs, mail_letters } = sampleJobs()
    const dependencies: WorkflowDependencies = {
        database,
        storage: new Storage(memoryStore().store),
        database_url: url,
        workflows: jobs.map((job) => job.workflow),
        dbos_pool_size: 4
    }
    const restart = async () => {
        await stopWorkflows()
        await startWorkflows(dependencies)
        expect(DBOS.isInitialized()).toBe(true)
    }
    await startWorkflows(dependencies)
    const { browser, token } = await owner(setup)

    // A run from before, which stopped: someone turned it off on purpose
    world.fails = "The letters are on hold"
    const on_hold = await dbosWorkflows.start(
        mail_letters.workflow,
        { batch: "On hold", preview: false },
        { from_jobs: true }
    )
    await vi.waitFor(
        async () =>
            expect((await dbosWorkflows.run(on_hold))?.status).toBe("failed"),
        { timeout: 15_000, interval: 100 }
    )
    world.fails = null

    // Two that are asked for and held, one of them only for its cost,
    // and the stopped one, asked for again
    const letters = await heldBy(
        await start(setup, token, "mail-letters", { batch: "October" })
    )
    const pages = await heldBy(
        await start(setup, token, "sum-up-pages", { pages: 100 })
    )
    const again = await heldBy(
        await send(setup, token, "POST", `/api/workflows/runs/${on_hold}/retry`)
    )

    // They get old, the limit goes above what they cost, and the server
    // restarts, twice
    await database
        .update(job_requests)
        .set({ asked_at: new Date("2020-01-01") })
    const raised = await send(
        setup,
        browser,
        "PUT",
        "/api/settings/job_approval_limit",
        { value: 1_000_000 }
    )
    expect(raised.status).toBe(200)
    await restart()
    await sleep(LONG_ENOUGH)
    await restart()
    await sleep(LONG_ENOUGH)

    expect(world.mailed).toEqual([])
    const runs = await dbosWorkflows.runs()
    expect(runs.map(({ id, status }) => ({ id, status }))).toEqual([
        { id: on_hold, status: "failed" }
    ])
    const waiting = await database.select().from(job_requests)
    expect(waiting.map(({ id }) => id).sort()).toEqual(
        [letters, pages, again].map(({ request_id }) => request_id).sort()
    )
    expect(waiting.every(({ state }) => state === "waiting")).toBe(true)

    // A person approves one: it runs once, and the rest go on waiting
    const seen = await seenOn(setup, browser, letters.request_id)
    const pressed = await Promise.all([
        approve(setup, browser, letters.request_id, seen),
        approve(setup, browser, letters.request_id, seen)
    ])
    expect(pressed.map(({ status }) => status).sort()).toEqual([200, 409])
    await vi.waitFor(
        async () =>
            expect(
                (await dbosWorkflows.run(`job-request-${letters.request_id}`))
                    ?.status
            ).toBe("succeeded"),
        { timeout: 15_000, interval: 100 }
    )
    await restart()
    await sleep(LONG_ENOUGH)
    expect(world.mailed).toEqual([{ batch: "October", preview: false }])

    // The stopped one runs again only when its own request is approved
    expect((await dbosWorkflows.run(on_hold))?.status).toBe("failed")
    await approve(
        setup,
        browser,
        again.request_id,
        await seenOn(setup, browser, again.request_id)
    )
    await vi.waitFor(
        async () =>
            expect((await dbosWorkflows.run(on_hold))?.status).toBe(
                "succeeded"
            ),
        { timeout: 15_000, interval: 100 }
    )
    expect(world.mailed).toEqual([
        { batch: "October", preview: false },
        { batch: "On hold", preview: false }
    ])
})
