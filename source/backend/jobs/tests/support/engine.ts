import { DBOS } from "@dbos-inc/dbos-sdk"
import { afterAll, beforeAll, expect, inject, vi } from "vitest"
import {
    dbosWorkflows,
    startWorkflows,
    stopWorkflows
} from "@/backend/workflows/engine"
import type { WorkflowDependencies } from "@/backend/workflows/process"
import type { RunStatus } from "@/backend/workflows/runs"
import { connect } from "@/database"
import { Storage } from "@/database/storage"
import { newDatabaseName } from "@/database/tests/support/database"
import { databaseUrl, onServer, quoted } from "@/database/tests/support/server"
import { memoryStore } from "@/database/tests/support/storage"
import type { Job } from "../../define"

/**
 * DBOS itself, in real time, on a database of the test file's own, to run
 * jobs on. Called once, at the top of a file with a worker of its own
 * (vitest.config.ts, `ISOLATED`), since DBOS is one per process.
 */
export function jobsEngine() {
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

    afterAll(async () => {
        await stopWorkflows()
        await database.$client.end()
        await onServer((client) =>
            client.query(`drop database ${quoted(name)} with (force)`)
        )
    })

    // Runs these jobs in this process, until `stopWorkflows()`
    async function run(jobs: Job[]) {
        const dependencies: WorkflowDependencies = {
            database,
            storage: new Storage(memoryStore().store),
            database_url: url,
            workflows: jobs.map((job) => job.workflow),
            dbos_pool_size: 4
        }
        await startWorkflows(dependencies)
        expect(DBOS.isInitialized()).toBe(true)
    }

    // Waits for the run at `id` to be where `status` says, and answers it
    async function until(id: string, status: RunStatus) {
        return await vi.waitFor(
            async () => {
                const found = await dbosWorkflows.run(id)
                expect(found?.status).toBe(status)
                return found
            },
            { timeout: 15_000, interval: 100 }
        )
    }

    return { database, run, until }
}
