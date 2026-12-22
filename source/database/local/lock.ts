import { randomUUID } from "node:crypto"
import {
    mkdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync
} from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { codeOf, isGone } from "./leftovers.ts"

/**
 * One process at a time starts, stops or resets this checkout's Postgres
 * (server.ts). A dev server starts it again when it dies (hold.ts), often
 * just as an agent's tests or another dev server need it too: without this,
 * the second would meet a server that's still starting, or a reset's half
 * deleted folder.
 *
 * It's a file in `.postgres/` that names the process holding it. One left by
 * a process that was killed is taken over. Should two ever hold it at once,
 * Postgres itself still refuses a second server on the same data.
 *
 * Node runs this file from source, as it does server.ts, so it imports only
 * packages and files beside it, named with their extension.
 */
export const LOCK = "lock"

// Longer than any start, stop or reset takes, so a lock this old was left by
// a process whose ID another has taken since
const LEFT_AFTER = 5 * 60 * 1000

// Far longer than clearing one takes, so whoever was at it was killed too
const CLEARING_FOR = 5000

// How often a process that's waiting looks again, and how long it waits
// before it says so
const LOOK_EVERY = 100
const SAY_AFTER = 5000

/** Runs `work` once no other process holds the lock in `directory`. */
export async function locked<Result>(
    directory: string,
    work: () => Result | Promise<Result>
): Promise<Result> {
    mkdirSync(directory, { recursive: true })
    const file = join(directory, LOCK)
    const mine = `${process.pid} ${randomUUID()}`
    const asked_at = Date.now()
    let said = false
    while (!take(file, mine)) {
        const held = read(file)
        if (!said && Date.now() - asked_at > SAY_AFTER) {
            said = true
            // Not on stdout, which `server.ts url` keeps for the URL
            console.warn(
                "Waiting for another process that's starting or stopping this checkout's Postgres",
                { process: held?.by.split(" ")[0] }
            )
        }
        if (held === null || !isLeft(held) || !clear(file, held.by)) {
            await sleep(LOOK_EVERY)
        }
    }
    try {
        return await work()
    } finally {
        if (read(file)?.by === mine) {
            rmSync(file, { force: true })
        }
    }
}

// Deletes the lock a dead process, `by`, left, and answers whether it did.
// One process at a time does, by a file of its own: two that met the same
// lock would otherwise each delete one, the second the lock the first had
// just taken.
function clear(file: string, by: string) {
    const clearing = `${file}-clearing`
    const other = read(clearing)
    if (other !== null && Date.now() - other.since > CLEARING_FOR) {
        rmSync(clearing, { force: true })
    }
    if (!take(clearing, by)) {
        return false
    }
    try {
        const still_there = read(file)?.by === by
        if (still_there) {
            rmSync(file, { force: true })
        }
        return still_there
    } finally {
        rmSync(clearing, { force: true })
    }
}

// Makes the file, unless it's there
function take(file: string, by: string) {
    try {
        writeFileSync(file, by, { flag: "wx" })
        return true
    } catch (error) {
        if (codeOf(error) === "EEXIST") {
            return false
        } else {
            throw error
        }
    }
}

// Who holds the lock and since when, or null once it's let go
function read(file: string) {
    try {
        return {
            by: readFileSync(file, "utf8"),
            since: statSync(file).mtimeMs
        }
    } catch (error) {
        if (codeOf(error) === "ENOENT") {
            return null
        } else {
            throw error
        }
    }
}

// Whether whoever holds the lock can't let it go any more. A file with no
// process in it is one being written.
function isLeft(held: { by: string; since: number }) {
    const pid = Number(held.by.split(" ")[0])
    return (
        Date.now() - held.since > LEFT_AFTER ||
        (Number.isInteger(pid) && pid > 0 && isGone(pid))
    )
}
