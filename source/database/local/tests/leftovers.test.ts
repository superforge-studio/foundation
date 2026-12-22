import { describe, expect, it } from "vitest"
import {
    isNamedIn,
    isOutOfSemaphores,
    isOutOfSlots,
    leftoversIn
} from "../leftovers"

// Which shared memory segments a start may clear (leftovers.ts), over what
// macOS's `ipcs -m -b -o -p` prints. Nothing here reads or removes a real one.

const HEADER = `IPC status from <running system> as of Mon Dec 21 21:12:32 PST 2026
T     ID     KEY        MODE       OWNER    GROUP NATTCH  SEGSZ  CPID  LPID
Shared Memory:`
const DEAD =
    "m 458782 0x0913f127 --rw-------     adam    staff      0     56  26415  26416"

// The only processes running
const RUNNING = [500, 501]

function leftovers(...rows: string[]) {
    return leftoversIn(
        [HEADER, ...rows, ""].join("\n"),
        "adam",
        (pid) => !RUNNING.includes(pid)
    )
}

describe("leftoversIn", () => {
    it("finds a dead server's segment, among others", () => {
        expect(
            leftovers(
                "m 7667712 0x095d3556 --rw-------     adam    staff     15     56    500    500",
                DEAD
            )
        ).toEqual([{ id: 458782, key: 0x0913f127, creator: 26415 }])
    })

    it.each([
        ["someone else's", DEAD.replace("adam", "root")],
        ["another size", DEAD.replace(" 56 ", " 57 ")],
        ["attached", DEAD.replace("  0  ", "  1  ")],
        ["made by a running process", DEAD.replace("26415", "500")],
        ["last attached by a running process", DEAD.replace("26416", "501")],
        ["never attached, as at a start", DEAD.replace("26416", "0")],
        ["made by no process it names", DEAD.replace("26415", "0")],
        ["without a key", DEAD.replace("0x0913f127", "0x00000000")],
        ["open to others", DEAD.replace("--rw-------", "--rw-rw-rw-")],
        ["already being removed", DEAD.replace("--rw-------", "D-rw-------")],
        ["not shared memory", DEAD.replace("m ", "s ")],
        ["missing a column", DEAD.replace("  26416", "")],
        ["with a column too many", `${DEAD} 1`],
        ["with a number that isn't one", DEAD.replace("26415", "-")],
        ["with a negative ID", DEAD.replace("458782", "-458782")]
    ])("leaves one %s", (_, row) => {
        expect(row).not.toBe(DEAD)
        expect(leftovers(row)).toEqual([])
    })

    it("leaves everything when the columns aren't the ones it knows", () => {
        const swapped = HEADER.replace("CPID  LPID", "LPID  CPID")
        expect(leftoversIn(`${swapped}\n${DEAD}`, "adam", () => true)).toEqual(
            []
        )
        expect(leftoversIn(DEAD, "adam", () => true)).toEqual([])
        expect(leftoversIn("", "adam", () => true)).toEqual([])
    })
})

describe("isNamedIn", () => {
    const segment = { id: 458782, key: 0x0913f127, creator: 26415 }
    const file = `26415
/checkout/.postgres/data
1797900000
54321

127.0.0.1
152301863    458782
ready
`

    it("knows the server that made the segment", () => {
        expect(isNamedIn(file, segment)).toBe(true)
    })

    it.each([
        ["another process", file.replace("26415", "26417")],
        ["another segment", file.replace("458782", "458783")],
        ["another key", file.replace("152301863", "152301864")],
        ["no segment yet", file.split("\n").slice(0, 5).join("\n")],
        ["nothing", ""]
    ])("doesn't take a file that names %s", (_, other) => {
        expect(isNamedIn(other, segment)).toBe(false)
    })
})

describe("isOutOfSlots", () => {
    const full =
        "2026-12-21 20:00:00 PST [1] FATAL:  could not create shared memory segment: No space left on device\nDETAIL:  Failed system call was shmget(key=1, size=56, 03600)."

    it("says so when that's what stopped the start", () => {
        expect(isOutOfSlots(full)).toBe(true)
    })

    it("doesn't for an earlier start's, or another error", () => {
        expect(isOutOfSlots(`${full}\n[2] FATAL:  something else`)).toBe(false)
        expect(isOutOfSlots("No space left on device")).toBe(false)
        expect(isOutOfSlots("")).toBe(false)
    })
})

describe("isOutOfSemaphores", () => {
    const full =
        "2026-12-21 20:00:00 PST [1] FATAL:  could not create semaphores: No space left on device\nDETAIL:  Failed system call was semget(1, 17, 03600)."

    it("says so when that's what stopped the start, and not for another", () => {
        expect(isOutOfSemaphores(full)).toBe(true)
        expect(isOutOfSlots(full)).toBe(false)
        expect(isOutOfSemaphores(`${full}\n[2] FATAL:  something else`)).toBe(
            false
        )
        expect(isOutOfSemaphores("")).toBe(false)
    })
})
