import { execFile, spawn } from "node:child_process"
import {
    existsSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import pg from "pg"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { localDirectory } from "../index"

// Starting, stopping and killing a real Postgres (server.ts): one of this
// file's own, in a folder that stands in for a checkout, since every other
// test is on this checkout's.

const run = promisify(execFile)
const SERVER = fileURLToPath(new URL("../server.ts", import.meta.url))
const DEV_SERVER = fileURLToPath(
    new URL("./support/dev-server.ts", import.meta.url)
)

let checkout = ""

beforeAll(() => {
    checkout = realpathSync(mkdtempSync(join(tmpdir(), "app-checkout-")))
})

afterAll(async () => {
    await server("stop")
    // Beside the checkout when this is root
    rmSync(localDirectory(checkout), { recursive: true, force: true })
    rmSync(checkout, { recursive: true, force: true })
}, 60_000)

async function server(...command: string[]) {
    return await serverOf(checkout, ...command)
}

async function serverOf(folder: string, ...command: string[]) {
    const { stdout } = await run(
        process.execPath,
        ["--disable-warning=ExperimentalWarning", SERVER, ...command],
        { cwd: folder }
    )
    return stdout.trim()
}

const kept = (name: string, folder = checkout) =>
    join(localDirectory(folder), name)

// The process its postmaster.pid names, or null when it isn't running
function processId(folder = checkout) {
    const file = kept("data/postmaster.pid", folder)
    if (!existsSync(file)) {
        return null
    }
    const id = Number(readFileSync(file, "utf8").split("\n")[0])
    try {
        process.kill(id, 0)
        return id
    } catch {
        // A killed server leaves its file
        return null
    }
}

// Killed outright, as when an agent's session ends
function kill(folder = checkout) {
    const id = processId(folder)
    if (id === null) {
        throw new Error("It isn't running")
    }
    process.kill(id, "SIGKILL")
    return id
}

async function query(sql: string) {
    const client = new pg.Client({ connectionString: await server("url") })
    await client.connect()
    try {
        return (await client.query(sql)).rows
    } finally {
        await client.end()
    }
}

describe("this checkout's Postgres", () => {
    it("starts once, however many start it at once", async () => {
        const urls = await Promise.all([1, 2, 3].map(() => server("url")))
        expect(new Set(urls).size).toBe(1)
        const left_behind = readdirSync(localDirectory(checkout)).filter(
            (name) => name.startsWith("lock") || name.startsWith("initdb-")
        )
        expect(left_behind).toEqual([])
    }, 60_000)

    it("comes back on its port, with its data, once it's killed", async () => {
        const url = await server("url")
        // Waited for, as this Postgres's writes aren't by default (SETTINGS)
        await query(
            "set synchronous_commit = on; create table kept as select 1 as one"
        )
        kill()
        await Promise.all([server("revive"), server("revive")])
        expect(processId()).not.toBeNull()
        expect(await server("url")).toBe(url)
        expect(await query("select one from kept")).toEqual([{ one: 1 }])
    }, 60_000)

    it("isn't brought back once it's stopped on purpose, until it's started", async () => {
        await server("stop")
        await server("revive")
        expect(processId()).toBeNull()

        // Killed and then stopped, before a dev server gets to it
        await server("start")
        kill()
        await server("stop")
        await server("revive")
        expect(processId()).toBeNull()

        await server("start")
        expect(processId()).not.toBeNull()
        kill()
        await server("revive")
        expect(processId()).not.toBeNull()
    }, 60_000)

    it("comes back by itself under a dev server, unless it's stopped", async () => {
        await server("start")
        const dev_server = spawn(
            process.execPath,
            ["--disable-warning=ExperimentalWarning", DEV_SERVER],
            { cwd: checkout }
        )
        const ended = new Promise<number | null>((resolve) => {
            dev_server.once("exit", resolve)
        })
        // Its URL, and then what it says of its Postgres
        let said = ""
        dev_server.stderr.on("data", (chunk) => {
            said += String(chunk)
        })
        const lines = createInterface({ input: dev_server.stdout })
        const url = await new Promise<string>((resolve, reject) => {
            lines.once("line", resolve)
            lines.once("close", () => reject(new Error(said)))
        })
        const held = async () => {
            const holding = await query(
                "select 1 from pg_stat_activity where application_name = 'app dev server'"
            )
            expect(holding.length).toBe(1)
        }
        await vi.waitFor(held, 10_000)

        // A request that comes once it knows waits until it's back. Nothing
        // here starts it: `query` would.
        expect(await (await fetch(url)).text()).toBe("up")
        kill()
        await vi.waitFor(() => expect(said).toContain("is starting it"), {
            timeout: 10_000,
            interval: 5
        })
        expect(await (await fetch(url)).text()).toBe("up")
        expect(processId()).not.toBeNull()
        await vi.waitFor(held, 10_000)

        await server("stop")
        await sleep(2000)
        expect(processId()).toBeNull()
        expect(await (await fetch(url)).text()).toBe("down")

        // It closes with nothing left to wait for
        dev_server.stdin.end()
        expect(await ended).toBe(0)
        expect(processId()).toBeNull()
    }, 60_000)

    it("isn't made anew for a dev server, which would find no tables", async () => {
        await server("stop")
        rmSync(kept("stopped"))
        rmSync(kept("data"), { recursive: true })
        await expect(server("revive")).rejects.toThrow("run `pnpm dev` again")
        expect(existsSync(kept("data"))).toBe(false)
    }, 60_000)

    // Only macOS leaves them behind for good (semaphores.ts)
    it.runIf(process.platform === "darwin")(
        "clears the semaphores of one that was killed and deleted, and no other's",
        async () => {
            const make = () =>
                realpathSync(mkdtempSync(join(tmpdir(), "app-checkout-")))
            const [deleted, running] = [make(), make()]
            const held = async (id: number) =>
                (await serverOf(running, "semaphores"))
                    .split("\n")
                    .filter((line) => line.includes(` process ${id}:`))
            try {
                await serverOf(running, "start")
                await serverOf(deleted, "start")
                await server("stop")
                const id = kill(deleted)
                rmSync(deleted, { recursive: true })
                // Unless another checkout's start has cleared them already
                await vi.waitFor(async () => {
                    for (const line of await held(id)) {
                        expect(line).toContain("its server was killed")
                    }
                }, 10_000)

                await server("start")
                expect(await held(id)).toEqual([])
                expect(await held(processId(running) ?? 0)).toEqual([
                    expect.stringContaining("its server is running")
                ])
            } finally {
                await serverOf(running, "stop")
                rmSync(running, { recursive: true })
                rmSync(deleted, { recursive: true, force: true })
            }
        },
        60_000
    )
})
