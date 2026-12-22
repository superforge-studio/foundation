import { statSync } from "node:fs"
import { userInfo } from "node:os"
import { isGone, run } from "./leftovers.ts"
import { forget, note, notedServers, type Server, serverIn } from "./noted.ts"

/**
 * Clears the System V semaphores that a checkout's killed Postgres left on a
 * Mac.
 *
 * Each running Postgres holds some 600 of the 87,381 macOS allows, in sets
 * of 17. One that's killed never gives them back. If its checkout starts it
 * again, Postgres clears them itself. If the checkout is deleted, nothing
 * does until the Mac restarts, and once they run out no Postgres starts.
 *
 * A set goes only when all of this is so, and is left and counted when any
 * of it can't be shown:
 *
 * - **It's a Postgres's.** Postgres makes one semaphore more than it uses in
 *   each set, the last, and leaves the number 537 in it
 *   (`IpcSemaphoreCreate`, in its sysv_sema.c). The kernel keeps which
 *   process did, which is the server.
 * - **That server was a checkout's** (noted.ts), and the set's key is one it
 *   would have taken: Postgres counts up from its data folder's inode.
 * - **That server is gone, and so is every process it started.** A process
 *   that outlives its server can still be using its semaphores, and then
 *   it's also still attached to the server's shared memory, which it has
 *   been since it started. The kernel lists that by the server's process.
 *
 * A set that's dead stays dead: a server that starts never takes on an old
 * one, even on the same data folder. It deletes it and makes another, with
 * another ID. So nothing that starts or clears at the same time can turn a
 * set this has found dead into one that's in use.
 *
 * Node runs this file from source, as it does server.ts, so it imports only
 * packages and files beside it, named with their extension.
 */

// The semaphores in each of Postgres 18's sets (SEMAS_PER_SET and one more),
// the last of them, and the number it leaves there (PGSemaMagic)
const SET_SIZE = 17
const LAST = SET_SIZE - 1
const POSTGRES_MARK = 537

// Postgres makes its sets for its own user alone
const PRIVATE = "--ra-------"

// How many keys past its data folder's inode a server's sets can be. It
// passes over the keys that are taken, a thousand at most.
const KEYS_TRIED = 1000

// How long clearing may hold up a start
const TIME_LIMIT = 2000

/** A set of semaphores: its ID, its key and the process that made it. */
export type SemaphoreSet = { id: number; key: number; creator: number }

/** What can be shown of the server that made some sets */
export type State =
    // It's running
    | "running"
    // It's gone, but a process it started is still attached to its memory
    | "outlived"
    // Its process's number is a running process's, which isn't shown to be it
    | "unclear"
    // It's gone, with all it started, but nothing shows whose it was
    | "unknown"
    // It's gone, with all it started, and it was a checkout's
    | "dead"

/** The sets one server made, whose it was if that's known, and its state. */
export type Holding = {
    creator: number
    server: Server | undefined
    sets: SemaphoreSet[]
    state: State
}

// How the sets and the shared memory are listed. The capital letter first
// prints the limits too, which it can't without saying so when the kernel
// won't answer: otherwise it can print an empty list, as if there were none.
const LIST_SETS = ["-S", "-s", "-b"]
const LIST_SEGMENTS = ["-M", "-m", "-o", "-p"]

// What the first prints: its columns, and a row of them
const SET_COLUMNS = "T ID KEY MODE OWNER GROUP NSEMS"
const SET_ROW =
    /^s\s+(?<id>\d+)\s+0x(?<key>[0-9a-f]{8})\s+(?<mode>\S{11})\s+(?<owner>\S+)\s+\S+\s+(?<size>\d+)\s*$/

// What the second does
const SEGMENT_COLUMNS = "T ID KEY MODE OWNER GROUP NATTCH CPID LPID"
const SEGMENT_ROW =
    /^m\s+\d+\s+0x[0-9a-f]{8}\s+\S{11}\s+\S+\s+\S+\s+(?<attached>\d+)\s+(?<creator>\d+)\s+\d+\s*$/

/**
 * The sets in `ipcs`'s list that could be `user`'s Postgres's:
 * private, with a key, and of its size. Throws under columns it doesn't
 * know.
 */
export function setsIn(listing: string, user: string) {
    checkColumns(listing, SET_COLUMNS)
    return listing.split("\n").flatMap((line) => {
        const row = SET_ROW.exec(line)?.groups
        const key = Number.parseInt(row?.key ?? "", 16)
        return row !== undefined &&
            row.owner === user &&
            row.mode === PRIVATE &&
            Number(row.size) === SET_SIZE &&
            key > 0
            ? [{ id: Number(row.id), key }]
            : []
    })
}

/**
 * The processes in `ipcs`'s list that made shared memory
 * something is still attached to. Throws when any of it can't be read, since
 * what's missing from the answer is taken as in use by nothing.
 */
export function attachedIn(listing: string) {
    checkColumns(listing, SEGMENT_COLUMNS)
    const rows = listing.split("\n").filter((line) => /^m\s/.test(line))
    return new Set(
        rows.flatMap((line) => {
            const row = SEGMENT_ROW.exec(line)?.groups
            if (row === undefined) {
                throw new Error(`ipcs printed a row that isn't one: ${line}`)
            }
            return Number(row.attached) > 0 ? [Number(row.creator)] : []
        })
    )
}

/**
 * The sets by the server that made them, with what can be shown of it:
 * `servers` are the checkouts' own, `gone` the creators with no process any
 * more, and `attached` the ones whose memory is still in use.
 */
export function holdingsOf(
    sets: SemaphoreSet[],
    servers: Server[],
    gone: Set<number>,
    attached: Set<number>
): Holding[] {
    const holdings = new Map<string, Holding>()
    for (const set of sets) {
        const { creator } = set
        const server = servers.find((one) => couldHaveMade(one, set))
        const name = `${creator}-${server?.inode}`
        const holding = holdings.get(name) ?? {
            creator,
            server,
            sets: [],
            state: stateOf(
                gone.has(creator),
                attached.has(creator),
                server !== undefined
            )
        }
        holding.sets.push(set)
        holdings.set(name, holding)
    }
    return [...holdings.values()]
}

function stateOf(
    is_gone: boolean,
    is_attached: boolean,
    is_ours: boolean
): State {
    if (!is_gone) {
        return is_attached ? "running" : "unclear"
    } else if (is_attached) {
        return "outlived"
    } else {
        return is_ours ? "dead" : "unknown"
    }
}

function couldHaveMade(server: Server, set: SemaphoreSet) {
    // A key is 32 bits, so the inode's higher ones don't count
    const past = Number(BigInt.asUintN(32, BigInt(set.key) - server.inode))
    return server.pid === set.creator && past > 0 && past <= KEYS_TRIED
}

/**
 * Every Postgres's semaphores on this Mac that are this user's, by the
 * server that made them. `folder` is any on the volume checkouts are on.
 *
 * The order it looks in matters. A server is noted once it has its sets, so
 * the notes come before the sets, and a note with no sets is an old one. And
 * whether anything is attached to a server's memory comes last, once the
 * server is known to be gone: from then on only fewer can be.
 */
export function semaphoreHoldings(folder: string) {
    const servers = notedServers()
    const sets = madeByPostgres(
        setsIn(printed("/usr/bin/ipcs", LIST_SETS), userInfo().username)
    )
    const vouched = vouchedFor(
        sets.filter((set) => !servers.some((one) => couldHaveMade(one, set))),
        statSync(folder).dev
    )
    const creators = new Set(sets.map(({ creator }) => creator))
    const gone = new Set([...creators].filter(isGone))
    const attached = attachedIn(printed("/usr/bin/ipcs", LIST_SEGMENTS))
    return {
        servers,
        holdings: holdingsOf(sets, [...servers, ...vouched], gone, attached)
    }
}

// The sets with Postgres's mark, each with the process that left it
function madeByPostgres(sets: { id: number; key: number }[]): SemaphoreSet[] {
    const keys = new Map(sets.map(({ id, key }) => [id, key]))
    const rows = printed("/usr/bin/perl", ["-e", READ, ...keys.keys()])
    return rows.split("\n").flatMap((row) => {
        const [id = 0, mark, creator = 0] = row.split(" ").map(Number)
        const key = keys.get(id)
        return key !== undefined && mark === POSTGRES_MARK && creator > 0
            ? [{ id, key, creator }]
            : []
    })
}

// The servers of sets nothing noted, as an earlier release's aren't, while
// their data folders are still there to say they're a checkout's. A server's
// first key is one past its folder's inode, and macOS opens a folder by its
// inode.
function vouchedFor(sets: SemaphoreSet[], device: number) {
    const first_keys = new Map<number, number>()
    for (const { creator, key } of sets) {
        first_keys.set(creator, Math.min(key, first_keys.get(creator) ?? key))
    }
    return [...first_keys].flatMap(([creator, key]) => {
        const server = serverIn(`/.vol/${device}/${key - 1}`)
        return server?.pid === creator ? [server] : []
    })
}

/**
 * Clears the semaphores of every dead server that was a checkout's but
 * `data`'s own, which Postgres clears itself as it starts. It never throws:
 * a start goes on without it.
 */
export function clearSemaphores(data: string) {
    if (process.platform !== "darwin") {
        return
    }
    try {
        const started_at = Date.now()
        const { ino } = statSync(data, { bigint: true })
        const { servers, holdings } = semaphoreHoldings(data)
        // While its folder is there to say so
        for (const { server } of holdings) {
            if (server !== undefined && !servers.includes(server)) {
                note(server)
            }
        }
        for (const server of servers) {
            if (
                isGone(server.pid) &&
                !holdings.some(({ creator }) => creator === server.pid)
            ) {
                forget(server)
            }
        }

        const cleared = holdings
            .filter(({ server }) => server?.inode !== ino)
            .map((holding) =>
                Date.now() - started_at < TIME_LIMIT ? clear(holding) : 0
            )
            .filter((sets) => sets > 0)
        if (cleared.length > 0) {
            const sets = cleared.reduce((sum, count) => sum + count)
            // Not on stdout, which `server.ts url` keeps for the URL
            console.warn(
                `Cleared ${sets * SET_SIZE} semaphores left by ${cleared.length} Postgres ${cleared.length === 1 ? "server" : "servers"} that ${cleared.length === 1 ? "was" : "were"} killed`
            )
        }
    } catch {
        // Whatever it couldn't clear only stays taken, as it was
    }
}

/**
 * Removes a dead server's sets, and answers how many it did: none of any
 * other server's.
 */
export function clear({ creator, sets, state }: Holding) {
    return state === "dead"
        ? Number(
              run("/usr/bin/perl", [
                  "-e",
                  REMOVE,
                  String(creator),
                  ...sets.map(({ id }) => String(id))
              ]) ?? 0
          )
        : 0
}

const REASONS: Record<State, string> = {
    running: "its server is running",
    outlived: "its server is gone, but a process it started isn't",
    unclear: "a running process has its server's number, so it may not be gone",
    unknown: "its server is gone, but nothing shows it was a checkout's",
    dead: "its server was killed"
}

/**
 * Says which servers' semaphores clearing would remove, and which it would
 * leave and why, and removes none. A start clears without asking: this is
 * for looking first.
 */
export function listSemaphores(folder: string) {
    const { holdings } = semaphoreHoldings(folder)
    const rows = (to_clear: boolean) =>
        holdings
            .filter(({ state }) => (state === "dead") === to_clear)
            .map(
                ({ creator, sets, state, server }) =>
                    `  ${sets.length * SET_SIZE}, process ${creator}: ${REASONS[state]}${server === undefined ? "" : ` (${server.data})`}`
            )
    console.info(
        [
            `Clearing would remove ${countOf(holdings, true)} of Postgres's semaphores on this Mac:`,
            ...rows(true),
            `It would leave ${countOf(holdings, false)}:`,
            ...rows(false)
        ].join("\n")
    )
}

/** Clears the semaphores of the servers that had these process numbers. */
export function clearSemaphoresOf(folder: string, creators: number[]) {
    for (const creator of creators) {
        const holdings = semaphoreHoldings(folder).holdings.filter(
            (holding) => holding.creator === creator
        )
        const cleared = holdings.reduce((sum, one) => sum + clear(one), 0)
        console.info(
            `Process ${creator}: cleared ${cleared * SET_SIZE} semaphores`,
            { found: holdings.map(({ state }) => REASONS[state]) }
        )
    }
}

function countOf(holdings: Holding[], to_clear: boolean) {
    return holdings
        .filter(({ state }) => (state === "dead") === to_clear)
        .reduce((sum, { sets }) => sum + sets.length * SET_SIZE, 0)
}

// `ipcs` can't say what's in a set, and Perl, which macOS comes with, can.
// The numbers are GETVAL and GETPID, from its sys/sem.h. A set that's gone
// by now (22 is EINVAL) is passed over, and anything else it can't read stops
// it, so what it answers is all there is.
const READ = `
for my $id (@ARGV) {
    my $mark = semctl($id, ${LAST}, 5, 0);
    my $creator = defined $mark ? semctl($id, ${LAST}, 4, 0) : undef;
    if (defined $creator) {
        print join(" ", $id, $mark + 0, $creator + 0), "\\n";
    } elsif ($! != 22) {
        exit 1;
    }
}`

// Looks at each set again right before it goes: still Postgres's, still that
// server's, and that server still gone (3 is ESRCH, no such process). The
// 0 that removes it is IPC_RMID, from sys/ipc.h.
const REMOVE = `
my ($creator, @ids) = @ARGV;
my $removed = 0;
for my $id (@ids) {
    my $mark = semctl($id, ${LAST}, 5, 0);
    my $made_by = semctl($id, ${LAST}, 4, 0);
    next unless defined $mark && $mark == ${POSTGRES_MARK};
    next unless defined $made_by && $made_by == $creator;
    last if kill(0, $creator) || $! != 3;
    $removed++ if defined semctl($id, 0, 0, 0);
}
print $removed;`

function checkColumns(listing: string, columns: string) {
    const lines = listing.split("\n")
    if (!lines.some((line) => line.trim().split(/\s+/).join(" ") === columns)) {
        throw new Error("ipcs didn't print the columns this knows")
    }
}

function printed(command: string, args: (string | number)[]) {
    const output = run(command, args.map(String))
    if (output === undefined) {
        throw new Error(`${command} failed`)
    }
    return output
}
