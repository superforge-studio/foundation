import { describe, expect, test } from "vitest"
import type { PaletteSearch } from "../items"
import { askedOf, asksFor, stateOf } from "../searches"

// Where a search stands for what's typed (../searches.ts): what it shows
// while its answer is on its way, and that an answer for other words never
// shows

const search: PaletteSearch = {
    key: "results",
    heading: "Results",
    find: async () => []
}

const sam = {
    query: "sam",
    items: [
        { id: "1", title: "Sam Lee", href: "/admin", track: "palette-result" }
    ]
}

describe("stateOf", () => {
    test("its answer for what's typed shows, and it's done", () => {
        const state = stateOf({
            search,
            query: "sam",
            asked: "sam",
            answer: sam,
            fetching: false,
            failed: false
        })
        expect(state.found.items).toHaveLength(1)
        expect(state.searching).toBe(false)
        expect(state.failed).toBe(false)
    })

    test("while typing goes on, the answer for the same words stays, searching", () => {
        const state = stateOf({
            search,
            query: "sam l",
            asked: "sam",
            answer: sam,
            fetching: false,
            failed: false
        })
        expect(state.found.items).toHaveLength(1)
        expect(state.searching).toBe(true)
    })

    test("an answer for other words never shows", () => {
        const state = stateOf({
            search,
            query: "pat",
            asked: "pat",
            answer: sam,
            fetching: true,
            failed: false
        })
        expect(state.found.items).toEqual([])
        expect(state.searching).toBe(true)
    })

    test("it's searching until it's been asked what's typed and answered", () => {
        expect(
            stateOf({
                search,
                query: "sam",
                asked: "sam",
                answer: sam,
                fetching: true,
                failed: false
            }).searching
        ).toBe(true)
    })

    test("a failure shows only once the answer for what's typed failed", () => {
        const failing = {
            search,
            answer: undefined,
            fetching: false,
            failed: true
        }
        expect(stateOf({ ...failing, query: "sam", asked: "sam" }).failed).toBe(
            true
        )
        expect(
            stateOf({ ...failing, query: "sam l", asked: "sam" }).failed
        ).toBe(false)
    })

    test("nothing typed, it shows nothing and isn't searching", () => {
        const state = stateOf({
            search,
            query: "",
            asked: "sam",
            answer: sam,
            fetching: false,
            failed: false
        })
        expect(state.found.items).toEqual([])
        expect(state.searching).toBe(false)
    })
})

test("a search is asked only once what's typed is as long as its shortest", () => {
    expect(asksFor({}, "s")).toBe(true)
    expect(asksFor({}, "")).toBe(false)
    expect(asksFor({ shortest: 2 }, "s")).toBe(false)
    expect(asksFor({ shortest: 2 }, "sa")).toBe(true)
    // Its letters, not the space that finishes a word
    expect(asksFor({ shortest: 2 }, "s ")).toBe(false)
})

test("a search is asked what's typed from its first word, a finished word's space kept", () => {
    expect(askedOf("kev")).toBe("kev")
    expect(askedOf("  kev")).toBe("kev")
    // The space says the word is finished, so it's no longer a word's start
    expect(askedOf("kev ")).toBe("kev ")
    expect(askedOf("kev   ")).toBe("kev ")
    expect(askedOf("   ")).toBe("")
})
