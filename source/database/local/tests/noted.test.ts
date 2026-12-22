import {
    mkdirSync,
    mkdtempSync,
    readdirSync,
    rmSync,
    statSync,
    writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { forget, note, notedServers, serverIn } from "../noted"

// Which servers were a checkout's (noted.ts), in a folder of each test's own.

let directory = ""

beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "app-noted-"))
})

afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
})

describe("serverIn", () => {
    // A data folder a server was killed on, and the port file beside it
    function folder(
        path = ".postgres/data",
        { named = path, port = "54321" } = {}
    ) {
        const data = join(directory, path)
        mkdirSync(data, { recursive: true })
        writeFileSync(
            join(data, "postmaster.pid"),
            `26415\n${join(directory, named)}\n1797900000\n54321\n\n127.0.0.1\n`
        )
        writeFileSync(join(data, "..", "port"), `${port}\n`)
        return data
    }

    it("knows a checkout's server by its folder", () => {
        const data = folder()
        const inode = statSync(data, { bigint: true }).ino
        expect(serverIn(data)).toEqual({ pid: 26415, inode, data })
    })

    it("doesn't take another's for one", () => {
        expect(serverIn(folder("postgres/data"))).toBeUndefined()
        expect(
            serverIn(folder(".postgres/data", { named: "var/postgres" }))
        ).toBeUndefined()
        expect(
            serverIn(folder(".postgres/data", { port: "54322" }))
        ).toBeUndefined()
        const data = folder()
        rmSync(join(data, "..", "port"))
        expect(serverIn(data)).toBeUndefined()
        rmSync(join(data, "postmaster.pid"))
        expect(serverIn(data)).toBeUndefined()
        expect(serverIn(join(directory, "none"))).toBeUndefined()
    })
})

describe("notedServers", () => {
    const one = { pid: 500, inode: 132400695n, data: "/one/.postgres/data" }
    const two = { pid: 501, inode: 2n ** 60n + 1n, data: "/two/.postgres/data" }

    it("has what was noted until it's forgotten", () => {
        const notes = join(directory, "a", "b")
        expect(notedServers(notes)).toEqual([])
        note(one, notes)
        note(one, notes)
        note(two, notes)
        expect(notedServers(notes)).toEqual([one, two])
        forget(one, notes)
        forget(one, notes)
        expect(notedServers(notes)).toEqual([two])
    })

    it("passes over a file that isn't a note", () => {
        for (const name of [".DS_Store", "500", "500-x", "-1-5", "0-5"]) {
            writeFileSync(join(directory, name), "")
        }
        // Nor does one it can't read hide the rest
        mkdirSync(join(directory, "7-7"))
        note(one, directory)
        expect(notedServers(directory)).toEqual([one])
        expect(readdirSync(directory).length).toBe(7)
    })

    it("never throws where it can't write", () => {
        writeFileSync(join(directory, "file"), "")
        note(one, join(directory, "file"))
        forget(one, join(directory, "file"))
        expect(notedServers(join(directory, "file"))).toEqual([])
    })
})
