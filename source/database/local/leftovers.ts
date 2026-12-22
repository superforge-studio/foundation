import { spawnSync } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { userInfo } from "node:os"

/**
 * Clears the shared memory slots that dead Postgres servers left on a Mac.
 *
 * macOS allows 32 System V shared memory segments, and each running
 * Postgres holds one. A server killed outright never gives its own back,
 * and if its checkout never starts again, it's taken until the Mac
 * restarts: enough of them, and no checkout's Postgres starts. So starting
 * one (server.ts) first removes those, and only those: a segment goes only
 * once everything about it says it's a dead server's, looked at again right
 * before. Whatever can't be told is left.
 *
 * Node runs this file from source, as it does server.ts, so it imports only
 * packages and files beside it, named with their extension.
 */

// The size of the one segment Postgres 18 makes, its header (PGShmemHeader
// in its pg_shmem.h), since the rest of its memory isn't System V's. Another
// program's could be as big, so `isPostgres` looks further.
const HEADER_BYTES = 56

// The number every Postgres segment's header starts with (PGShmemMagic)
const POSTGRES_MAGIC = "679834894"

// Postgres makes its segment for its own user alone. The first two are
// flags, like one already being removed.
const PRIVATE = "--rw-------"

// How long clearing may hold up a start, and any one command of it
const TIME_LIMIT = 2000
const COMMAND_TIME_LIMIT = 1000

export type Segment = { id: number; key: number; creator: number }

// `ipcs -m -b -o -p`'s columns, and a row of them
const COLUMNS = "T ID KEY MODE OWNER GROUP NATTCH SEGSZ CPID LPID"
const ROW =
    /^m\s+(?<id>\d+)\s+0x(?<key>[0-9a-f]{8})\s+(?<mode>\S{11})\s+(?<owner>\S+)\s+\S+\s+(?<attached>\d+)\s+(?<size>\d+)\s+(?<creator>\d+)\s+(?<last>\d+)\s*$/

/**
 * The segments in `ipcs -m -b -o -p`'s output that could be a dead
 * Postgres's: `user`'s, private, of its size, with a key, attached to
 * nothing, and with both the process that made it and the last one to attach
 * it gone. A row that doesn't read as expected isn't one, and nothing is
 * under columns that don't.
 */
export function leftoversIn(
    listing: string,
    user: string,
    isGone: (pid: number) => boolean
): Segment[] {
    const lines = listing.split("\n")
    if (!lines.some((line) => line.trim().split(/\s+/).join(" ") === COLUMNS)) {
        return []
    }
    return lines.flatMap((line) => {
        const row = ROW.exec(line)?.groups
        if (row === undefined) {
            return []
        }
        const id = Number(row.id)
        const key = Number.parseInt(row.key ?? "", 16)
        const creator = Number(row.creator)
        const last = Number(row.last)
        const is_leftover =
            row.owner === user &&
            row.mode === PRIVATE &&
            Number(row.size) === HEADER_BYTES &&
            Number(row.attached) === 0 &&
            key > 0 &&
            // 0 is a segment nothing has attached yet, as a server that's
            // just starting has for a moment
            creator > 0 &&
            last > 0 &&
            isGone(creator) &&
            isGone(last)
        return is_leftover ? [{ id, key, creator }] : []
    })
}

/**
 * Whether a data folder's postmaster.pid, which a killed server leaves, says
 * the segment was that server's: its process on the first line, and the
 * segment's key and ID on the seventh.
 */
export function isNamedIn(postmaster_file: string, segment: Segment) {
    const lines = postmaster_file.split("\n")
    return (
        lines[0]?.trim() === String(segment.creator) &&
        lines[6]?.trim().split(/\s+/).join(" ") ===
            `${segment.key} ${segment.id}`
    )
}

/**
 * Removes every dead server's segment but the one that's `data`'s own, which
 * Postgres clears itself as it starts, along with the rest of what that
 * server left. It never throws: a start goes on without it.
 */
export function clearLeftovers(data: string) {
    if (process.platform !== "darwin") {
        return
    }
    try {
        const started_at = Date.now()
        const { ino, dev } = statSync(data)
        const cleared = leftovers().filter(
            (segment) =>
                Date.now() - started_at < TIME_LIMIT &&
                segment.key !== keyOf(ino) &&
                isPostgres(segment, dev) &&
                // Again, right before it goes. An ID is never another
                // segment's later, so it can't be a new one by now.
                leftovers().some(
                    ({ id, key, creator }) =>
                        id === segment.id &&
                        key === segment.key &&
                        creator === segment.creator
                ) &&
                run("/usr/bin/ipcrm", ["-m", String(segment.id)]) !== undefined
        ).length
        if (cleared > 0) {
            // Not on stdout, which `server.ts url` keeps for the URL
            console.warn(
                `Cleared ${cleared} shared memory ${cleared === 1 ? "slot" : "slots"} left by Postgres servers that were killed`
            )
        }
    } catch {
        // Whatever it couldn't clear only stays taken, as it was
    }
}

/**
 * Whether what Postgres printed says it didn't start because every shared
 * memory slot is taken.
 */
export function isOutOfSlots(log: string) {
    return lastFailure(log).includes(
        "could not create shared memory segment: No space left on device"
    )
}

/** Whether it says that every semaphore is (semaphores.ts). */
export function isOutOfSemaphores(log: string) {
    return lastFailure(log).includes(
        "could not create semaphores: No space left on device"
    )
}

// The log keeps earlier starts' errors, so only the last one counts
function lastFailure(log: string) {
    const failures = log.split("\n").filter((line) => line.includes("FATAL:"))
    return failures.at(-1) ?? ""
}

function leftovers() {
    const listing = run("/usr/bin/ipcs", ["-m", "-b", "-o", "-p"])
    return leftoversIn(listing ?? "", userInfo().username, isGone)
}

/**
 * Whether no process has this ID. Only "no such process" is gone: one of
 * someone else's is still a process, and so is one that has taken a dead
 * one's ID.
 */
export function isGone(pid: number) {
    try {
        process.kill(pid, 0)
        return false
    } catch (error) {
        return codeOf(error) === "ESRCH"
    }
}

// Whether a segment is a Postgres's. Postgres takes its data folder's inode
// as the segment's key, and macOS opens a folder by its inode, so the
// folder's own postmaster.pid says. With the folder deleted, as a removed
// worktree's is, the segment's header does. The header is only read then,
// since reading it attaches the segment for a moment, and a server starting
// on that folder just then would take it as in use and stop.
function isPostgres(segment: Segment, device: number) {
    const folder = `/.vol/${device}/${segment.key}`
    if (!isDeleted(folder)) {
        try {
            const file = readFileSync(`${folder}/postmaster.pid`, "utf8")
            return isNamedIn(file, segment)
        } catch {
            // Not a data folder, or not one that says
            return false
        }
    }
    // Its magic number, its creator, and its data folder's device and inode
    const header = run("/usr/bin/perl", [
        "-e",
        `shmread($ARGV[0], $header, 0, ${HEADER_BYTES}) or exit 1; print join(" ", unpack("l l x32 l x4 Q", $header))`,
        String(segment.id)
    ])
    const [magic, creator, header_device, inode] = header?.split(" ") ?? []
    return (
        magic === POSTGRES_MAGIC &&
        creator === String(segment.creator) &&
        keyOf(Number(inode)) === segment.key &&
        isDeleted(`/.vol/${header_device}/${inode}`)
    )
}

// A key is 32 bits, the lowest of an inode's
function keyOf(inode: number) {
    return Number(BigInt.asUintN(32, BigInt(inode)))
}

function isDeleted(path: string) {
    try {
        statSync(path)
        return false
    } catch (error) {
        return codeOf(error) === "ENOENT"
    }
}

/** A system error's code, like `ENOENT`. */
export function codeOf(error: unknown) {
    return error instanceof Error && "code" in error ? error.code : undefined
}

/**
 * What a command printed, or undefined if it failed, took too long, or
 * complained: `ipcs` can say it couldn't ask, print an empty list, and
 * succeed.
 */
export function run(command: string, args: string[]) {
    const { status, stdout, stderr } = spawnSync(command, args, {
        encoding: "utf8",
        env: { LC_ALL: "C" },
        timeout: COMMAND_TIME_LIMIT
    })
    return status === 0 && stderr === "" ? stdout : undefined
}
