import type { QueryKey } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { LiveReads } from "../queries"
import { readsFor } from "../queries"
import {
    LiveRefresher,
    POLL_OTHERWISE_MS,
    POLL_WHILE_LIVE_MS
} from "../refresher"

// When the page reads its queries again for the live stream (refresher.ts),
// and which (queries.ts), on kinds of the test's own

const QUERIES: Record<string, LiveReads> = {
    orders: (id) =>
        id === null
            ? [["orders"]]
            : [
                  ["orders", id],
                  ["orders", "list"]
              ],
    team: [["users"]]
}

// A page whose tab, writes and reads the test sets and reads
function page() {
    const state = { visible: true, writing: false }
    const reads: { key: QueryKey; over_read: boolean }[] = []
    const refresher = new LiveRefresher(
        {
            invalidate: (key, over_read) => reads.push({ key, over_read }),
            writing: () => state.writing,
            visible: () => state.visible
        },
        QUERIES
    )
    return { state, reads, refresher }
}

beforeEach(() => {
    vi.useFakeTimers()
})

afterEach(() => {
    vi.useRealTimers()
})

describe("what a change reads", () => {
    test("is what its kind lists, for its ID, each key once", () => {
        expect(
            readsFor(
                [
                    { kind: "orders", id: "a" },
                    { kind: "orders", id: "b" },
                    { kind: "team", id: null }
                ],
                QUERIES
            )
        ).toEqual([
            ["orders", "a"],
            ["orders", "list"],
            ["orders", "b"],
            ["users"]
        ])
    })

    test("is everything, as a whole, for a kind the page doesn't know", () => {
        expect(readsFor([{ kind: "newer", id: "a" }], QUERIES)).toEqual([
            ["orders"],
            ["users"]
        ])
        expect(readsFor("everything", QUERIES)).toEqual([["orders"], ["users"]])
    })
})

describe("the page reads again", () => {
    test("a moment after a change, gathering those that come with it", () => {
        const { reads, refresher } = page()

        refresher.heard([{ kind: "orders", id: "a" }])
        vi.advanceTimersByTime(100)
        refresher.heard([{ kind: "orders", id: "a" }])
        expect(reads).toEqual([])
        vi.advanceTimersByTime(150)

        expect(reads).toEqual([
            { key: ["orders", "a"], over_read: true },
            { key: ["orders", "list"], over_read: true }
        ])
    })

    test("once the person's own write has landed, or after ten seconds", () => {
        const { state, reads, refresher } = page()
        state.writing = true

        refresher.heard([{ kind: "team", id: null }])
        vi.advanceTimersByTime(2000)
        expect(reads).toEqual([])
        state.writing = false
        vi.advanceTimersByTime(500)
        expect(reads).toHaveLength(1)

        state.writing = true
        refresher.heard([{ kind: "team", id: null }])
        vi.advanceTimersByTime(9000)
        expect(reads).toHaveLength(1)
        vi.advanceTimersByTime(1500)
        expect(reads).toHaveLength(2)
    })

    test("in a hidden tab only once it's showing, without starting reads in flight again", () => {
        const { state, reads, refresher } = page()
        state.visible = false

        refresher.heard([{ kind: "team", id: null }])
        vi.advanceTimersByTime(POLL_OTHERWISE_MS * 3)
        expect(reads).toEqual([])

        state.visible = true
        refresher.shown()
        // A timer of no delay runs a millisecond on, as Node's does
        vi.advanceTimersByTime(1)
        expect(reads).toEqual([
            { key: ["users"], over_read: false },
            { key: ["orders"], over_read: false }
        ])
    })

    test("everything, at once, when the stream missed changes", () => {
        const { reads, refresher } = page()

        refresher.missed()
        vi.advanceTimersByTime(1)

        expect(reads).toEqual([
            { key: ["orders"], over_read: true },
            { key: ["users"], over_read: true }
        ])
    })

    test("everything every 30 seconds without the stream, and every minute with it", () => {
        const { reads, refresher } = page()

        vi.advanceTimersByTime(POLL_OTHERWISE_MS + 1)
        expect(reads).toEqual([
            { key: ["orders"], over_read: false },
            { key: ["users"], over_read: false }
        ])

        refresher.connected(true)
        vi.advanceTimersByTime(POLL_WHILE_LIVE_MS - 1)
        expect(reads).toHaveLength(2)
        vi.advanceTimersByTime(2)
        expect(reads).toHaveLength(4)
    })

    test("nothing once it's stopped", () => {
        const { reads, refresher } = page()

        refresher.heard([{ kind: "team", id: null }])
        refresher.stop()
        vi.advanceTimersByTime(POLL_OTHERWISE_MS * 2)

        expect(reads).toEqual([])
    })
})
