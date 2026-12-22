import { execFile } from "node:child_process"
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
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

// Starting, stopping and killing a real Postgres (server.ts): one of this
// file's own, in a folder that stands in for a checkout, since every other
// test is on this checkout's.

const run = promisify(execFile)
const SERVER = fileURLToPath(new URL("../server.ts", import.meta.url))

let checkout = ""

beforeAll(() => {
    checkout = realpathSync(mkdtempSync(join(tmpdir(), "app-checkout-")))
})

afterAll(async () => {
    await server("stop")
    rmSync(checkout, { recursive: true, force: true })
}, 60_000)

async function server(...command: string[]) {
    const { stdout } = await run(
        process.execPath,
        ["--disable-warning=ExperimentalWarning", SERVER, ...command],
        { cwd: checkout }
    )
    return stdout.trim()
}

const kept = (name: string) => join(checkout, ".postgres", name)

// The process its postmaster.pid names, or null when it isn't running
function processId() {
    const file = kept("data/postmaster.pid")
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
function kill() {
    const id = processId()
    if (id === null) {
        throw new Error("It isn't running")
    }
    process.kill(id, "SIGKILL")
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
        expect(readdirSync(join(checkout, ".postgres")).sort()).toEqual([
            "data",
            "port",
            "server.log"
        ])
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

    it("isn't made anew for a dev server, which would find no tables", async () => {
        await server("stop")
        rmSync(kept("stopped"))
        rmSync(kept("data"), { recursive: true })
        await expect(server("revive")).rejects.toThrow("run `pnpm dev` again")
        expect(existsSync(kept("data"))).toBe(false)
    }, 60_000)
})
