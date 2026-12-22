import { spawnSync } from "node:child_process"
import {
    existsSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    utimesSync,
    writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { LOCK, locked } from "../lock"

// One at a time starts or stops this checkout's Postgres (lock.ts), in a
// folder of each test's own.

let directory = ""
let lock = ""

beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "app-lock-"))
    lock = join(directory, LOCK)
})

afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
})

describe("locked", () => {
    it("runs one at a time, and answers what each did", async () => {
        let running = 0
        let most = 0
        const work = async (number: number) => {
            running += 1
            most = Math.max(most, running)
            await sleep(5)
            running -= 1
            return number
        }
        const done = await Promise.all(
            [1, 2, 3].map((number) => locked(directory, () => work(number)))
        )
        expect(done).toEqual([1, 2, 3])
        expect(most).toBe(1)
        expect(existsSync(lock)).toBe(false)
    })

    it("lets go when what it ran throws", async () => {
        const failing = locked(directory, () => {
            throw new Error("no")
        })
        await expect(failing).rejects.toThrow("no")
        expect(existsSync(lock)).toBe(false)
    })

    it("takes over one a killed process left", async () => {
        const { pid } = spawnSync(process.execPath, ["--version"])
        writeFileSync(lock, `${pid} its-own`)
        expect(await locked(directory, () => "ran")).toBe("ran")
    })

    it("leaves one another process is taking over, so only one of them does", async () => {
        const { pid } = spawnSync(process.execPath, ["--version"])
        writeFileSync(lock, `${pid} its-own`)
        const clearing = `${lock}-clearing`
        writeFileSync(clearing, "")
        let ran = false
        const waiting = locked(directory, () => {
            ran = true
        })
        await sleep(250)
        expect(ran).toBe(false)

        // Unless that one was killed at it
        const long_ago = new Date(Date.now() - 6000)
        utimesSync(clearing, long_ago, long_ago)
        await waiting
        expect(ran).toBe(true)
        expect(readdirSync(directory)).toEqual([])
    })

    it("takes over one older than any start takes, whoever has its ID now", async () => {
        writeFileSync(lock, `${process.pid} its-own`)
        const long_ago = new Date(Date.now() - 6 * 60 * 1000)
        utimesSync(lock, long_ago, long_ago)
        expect(await locked(directory, () => "ran")).toBe("ran")
    })

    it.each([
        ["a running process has", `${process.pid} its-own`],
        ["is still being written", ""]
    ])("waits for one that %s", async (_, by) => {
        writeFileSync(lock, by)
        let ran = false
        const waiting = locked(directory, () => {
            ran = true
        })
        await sleep(250)
        expect(ran).toBe(false)
        expect(readFileSync(lock, "utf8")).toBe(by)
        rmSync(lock)
        await waiting
        expect(ran).toBe(true)
    })
})
