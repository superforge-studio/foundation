import {
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync
} from "node:fs"
import { userInfo } from "node:os"
import { dirname, join } from "node:path"

/**
 * Which Postgres servers on this Mac were a checkout's own, kept where
 * deleting the checkout doesn't delete it.
 *
 * What a killed server leaves behind says that it was a Postgres's, and
 * which process and folder it had, but not whose: with the folder deleted,
 * as a removed worktree's is, it could as well be Homebrew's or another
 * project's. So each server started here is noted (server.ts), and only a
 * noted one's semaphores are ever cleared (semaphores.ts).
 *
 * A note is a file named for the server's process and its
 * data folder's inode, with the folder's path in it for people to read.
 * Losing one is safe: that server's semaphores are then left.
 *
 * Node runs this file from source, as it does server.ts, so it imports only
 * packages and files beside it, named with their extension.
 */

/** A server: its process, its data folder, and that folder's inode. */
export type Server = { pid: number; inode: bigint; data: string }

// The same for every checkout and every project with this setup, since
// each clears what any of them left. It's in the user's own home folder,
// whatever `HOME` says.
function notesFolder() {
    return join(userInfo().homedir, "Library", "Caches", "superforge-postgres")
}

const NAME = /^(?<pid>[1-9]\d*)-(?<inode>[1-9]\d*)$/

/**
 * The server a data folder's postmaster.pid names, if it's a checkout's:
 * the folder is `.postgres/data`, and the `port` file beside it, which only
 * server.ts writes, has the port that server listened on. A killed server
 * leaves its postmaster.pid, and one that was stopped has none.
 */
export function serverIn(folder: string): Server | undefined {
    try {
        const inode = statSync(folder, { bigint: true }).ino
        const file = readFileSync(join(folder, "postmaster.pid"), "utf8")
        const [process_id, data = "", , port = ""] = file.split("\n")
        const pid = Number(process_id)
        const is_ours =
            Number.isInteger(pid) &&
            pid > 0 &&
            data.endsWith("/.postgres/data") &&
            port.trim() !== "" &&
            readFileSync(join(dirname(data), "port"), "utf8").trim() ===
                port.trim()
        return is_ours ? { pid, inode, data } : undefined
    } catch {
        // No such folder, or not one that says
        return undefined
    }
}

/** Every server that has been noted. */
export function notedServers(notes?: string): Server[] {
    try {
        const folder = notes ?? notesFolder()
        return readdirSync(folder).flatMap((name) => noteIn(folder, name))
    } catch {
        // None yet, or none that can be read
        return []
    }
}

function noteIn(folder: string, name: string): Server[] {
    const { pid, inode } = NAME.exec(name)?.groups ?? {}
    if (pid === undefined || inode === undefined) {
        return []
    }
    try {
        const data = readFileSync(join(folder, name), "utf8").trim()
        return [{ pid: Number(pid), inode: BigInt(inode), data }]
    } catch {
        // Forgotten by another start since it was listed
        return []
    }
}

/** Notes the server that's running on a data folder, on a Mac. */
export function noteServerIn(folder: string) {
    const server = process.platform === "darwin" ? serverIn(folder) : undefined
    if (server !== undefined) {
        note(server)
    }
}

/** Notes a server. It never throws: one that isn't noted is only left. */
export function note(server: Server, notes?: string) {
    try {
        const folder = notes ?? notesFolder()
        mkdirSync(folder, { recursive: true })
        writeFileSync(fileOf(server, folder), `${server.data}\n`)
    } catch {
        // Its semaphores are left, should it be killed
    }
}

/** Forgets a server that has nothing left to clear. */
export function forget(server: Server, notes?: string) {
    try {
        rmSync(fileOf(server, notes ?? notesFolder()), { force: true })
    } catch {
        // It's looked at again the next time
    }
}

function fileOf({ pid, inode }: Server, folder: string) {
    return join(folder, `${pid}-${inode}`)
}
