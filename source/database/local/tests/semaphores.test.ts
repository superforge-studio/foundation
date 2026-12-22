import { describe, expect, it } from "vitest"
import { attachedIn, holdingsOf, type State, setsIn } from "../semaphores"

// Which sets of semaphores a start may clear (semaphores.ts), over what
// macOS's `ipcs` prints. Nothing here reads or removes a real one:
// server.test.ts has a server that's killed.

const SETS = `IPC status from <running system> as of Tue Dec 22 01:19:41 PST 2026
T     ID     KEY        MODE       OWNER    GROUP NSEMS
Semaphores:`
const SET = "s 8519680 0x07e44638 --ra-------     adam    staff     17"

describe("setsIn", () => {
    const sets = (...rows: string[]) =>
        setsIn([SETS, ...rows, ""].join("\n"), "adam")

    it("finds the sets that could be this user's Postgres's", () => {
        expect(
            sets("s 1 0x00000001 --ra-ra-ra-     root    wheel      1", SET)
        ).toEqual([{ id: 8519680, key: 0x07e44638 }])
    })

    it.each([
        ["someone else's", SET.replace("adam", "root")],
        ["another size", SET.replace(" 17", " 18")],
        ["open to others", SET.replace("--ra-------", "--ra-ra----")],
        ["without a key", SET.replace("0x07e44638", "0x00000000")],
        ["not semaphores", SET.replace("s ", "m ")],
        ["missing a column", SET.replace("    staff", "")],
        ["with a column too many", `${SET} 1`]
    ])("leaves one %s", (_, row) => {
        expect(row).not.toBe(SET)
        expect(sets(row)).toEqual([])
    })

    it("stops at columns it doesn't know", () => {
        expect(() => setsIn(SET, "adam")).toThrow("columns")
        expect(() => setsIn("", "adam")).toThrow("columns")
    })
})

describe("attachedIn", () => {
    const SEGMENTS = `IPC status from <running system> as of Tue Dec 22 01:32:42 PST 2026
shminfo:
\tshmmax: 4194304\t(max shared memory segment size)
\tshmmni:      32\t(max number of shared memory identifiers)

T     ID     KEY        MODE       OWNER    GROUP NATTCH  CPID  LPID
Shared Memory:`

    it("answers whose memory is still in use, even once it's been removed", () => {
        const listing = `${SEGMENTS}
m 27459584 0x0b41127a --rw-------     adam    staff     10  55978  55978
m 8454145 0x0b66c45d --rw-------     adam    staff      0   3357   3357
m 2555916 0x00000000 --rw-------     adam    staff      1  21963  21963
`
        expect(attachedIn(listing)).toEqual(new Set([55978, 21963]))
        expect(attachedIn(SEGMENTS)).toEqual(new Set())
    })

    it.each([
        ["nothing", ""],
        ["other columns", SEGMENTS.replace("CPID  LPID", "LPID  CPID")],
        ["a row it can't read", `${SEGMENTS}\nm 1 0x00000001 --rw------- adam`]
    ])(
        "stops at %s, rather than take it as in use by nothing",
        (_, listing) => {
            expect(() => attachedIn(listing)).toThrow("ipcs")
        }
    )
})

describe("holdingsOf", () => {
    const INODE = 132400695n
    const server = { pid: 500, inode: INODE, data: "/one/.postgres/data" }
    const made = (creator: number, past = 1) => ({
        id: creator * 1000 + past,
        key: Number(BigInt.asUintN(32, INODE)) + past,
        creator
    })
    const stateOf = (
        sets: ReturnType<typeof made>[],
        {
            servers = [server],
            gone = [500],
            attached = []
        }: {
            servers?: (typeof server)[]
            gone?: number[]
            attached?: number[]
        } = {}
    ): State[] =>
        holdingsOf(sets, servers, new Set(gone), new Set(attached)).map(
            ({ state }) => state
        )

    it("knows a checkout's dead server, by its process and its folder", () => {
        const sets = [made(500), made(500, 2), made(500, 1000)]
        expect(holdingsOf(sets, [server], new Set([500]), new Set())).toEqual([
            { creator: 500, server, sets, state: "dead" }
        ])
    })

    it("leaves every other", () => {
        const sets = [made(500)]
        expect(stateOf(sets, { gone: [], attached: [500] })).toEqual([
            "running"
        ])
        expect(stateOf(sets, { gone: [] })).toEqual(["unclear"])
        expect(stateOf(sets, { attached: [500] })).toEqual(["outlived"])
        expect(stateOf(sets, { servers: [] })).toEqual(["unknown"])
    })

    it("doesn't take one server's sets for another's, though their keys mix", () => {
        const other = { ...server, pid: 501, inode: INODE + 7n }
        expect(
            stateOf([made(500, 8), made(501, 9), made(500, 10)], {
                servers: [server, other],
                attached: [501],
                gone: [500]
            })
        ).toEqual(["dead", "running"])
        // Nor one that only had the same process number, at another time
        expect(stateOf([made(500, 0), made(500, 1001), made(500, -1)])).toEqual(
            ["unknown"]
        )
    })

    it("counts a key as 32 bits of a longer inode", () => {
        const servers = [{ ...server, inode: INODE + (5n << 32n) }]
        expect(stateOf([made(500)], { servers })).toEqual(["dead"])
        const last = [{ ...server, inode: 0xfffffffen }]
        const wrapped = { id: 1, key: 3, creator: 500 }
        expect(stateOf([wrapped], { servers: last })).toEqual(["dead"])
    })
})
