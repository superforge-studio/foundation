import { File, Search } from "lucide-react"
import { describe, expect, test } from "vitest"
import { resultItem, type SearchResult } from "../results"
import { leadTrimmed, snippetParts } from "../snippet"

// The palette's Results (../results.tsx): what a result's row says and
// opens, and its snippet's marked words (../snippet.tsx)

describe("snippetParts", () => {
    test("marks what the server put between **", () => {
        expect(snippetParts("we **wrapped** the **truck** today")).toEqual([
            { text: "we ", matched: false },
            { text: "wrapped", matched: true },
            { text: " the ", matched: false },
            { text: "truck", matched: true },
            { text: " today", matched: false }
        ])
    })

    test("marks a match at the very start", () => {
        expect(snippetParts("**Wrap** quote")).toEqual([
            { text: "Wrap", matched: true },
            { text: " quote", matched: false }
        ])
    })

    test("reads a ** with no pair as written", () => {
        expect(snippetParts("a **wrap** costs 2**3")).toEqual([
            { text: "a ", matched: false },
            { text: "wrap", matched: true },
            { text: " costs 2**3", matched: false }
        ])
    })

    test("reads a snippet with no marks as plain", () => {
        expect(snippetParts("no marks here")).toEqual([
            { text: "no marks here", matched: false }
        ])
    })
})

describe("leadTrimmed", () => {
    test("keeps a short lead whole", () => {
        const parts = snippetParts("we **wrapped** it")
        expect(leadTrimmed(parts)).toEqual(parts)
    })

    test("cuts a long lead to its last words, from a word's start", () => {
        const [lead] = leadTrimmed(
            snippetParts(
                "Thanks again for the photos you sent over, we **wrapped** it"
            )
        )
        expect(lead).toEqual({ text: "…you sent over, we ", matched: false })
    })

    test("keeps a snippet with no match from its start", () => {
        const parts = snippetParts(
            "Is this for the office's van too, or only the trucks?"
        )
        expect(leadTrimmed(parts)).toEqual(parts)
    })
})

describe("resultItem", () => {
    const now = new Date("2026-12-16T12:00:00Z")
    const result: SearchResult = {
        kind: "file",
        id: "11111111-1111-4111-8111-111111111111",
        label: "File",
        title: "Spring price list.pdf",
        snippet: null,
        at: "2026-12-03T15:00:00.000Z",
        path: "/admin/files?file=11111111-1111-4111-8111-111111111111"
    }

    test("is its title, what it is, and when, opening where it's shown", () => {
        expect(resultItem(result, now)).toEqual({
            id: "file:11111111-1111-4111-8111-111111111111",
            title: "Spring price list.pdf",
            detail: "File",
            meta: "Dec 3",
            icon: File,
            href: "/admin/files?file=11111111-1111-4111-8111-111111111111",
            track: "palette-result-file"
        })
    })

    test("counts a kind's click by what it is, in a name's own words", () => {
        expect(resultItem({ ...result, kind: "team_member" }, now)?.track).toBe(
            "palette-result-team-member"
        )
    })

    test("draws a kind it has no icon for with the search's", () => {
        expect(resultItem({ ...result, kind: "invoice" }, now)?.icon).toBe(
            Search
        )
    })

    test("has no date for what didn't happen at a time", () => {
        expect(resultItem({ ...result, at: null }, now)?.meta).toBeUndefined()
    })

    test("isn't listed where the admin has no page for it", () => {
        expect(resultItem({ ...result, path: null }, now)).toBeNull()
    })
})
