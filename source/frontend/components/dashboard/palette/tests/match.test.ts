import { describe, expect, test } from "vitest"
import type { PaletteGroup, PaletteItem } from "../items"
import {
    listFor,
    matchItems,
    sameWords,
    wordStartScore,
    wordsOf
} from "../match"

// How the palette matches what's typed (../match.ts): by the starts of
// words, ranked, and what it lists around the searches' results

function item(title: string, keywords: string[] = []): PaletteItem {
    return { id: title, title, keywords, href: "/admin", track: "palette-test" }
}

function titles(items: readonly { title: string }[]) {
    return items.map(({ title }) => title)
}

describe("wordStartScore", () => {
    test("each word typed has to start a word of the text", () => {
        expect(wordStartScore("Settings", "set")).toBeGreaterThan(0)
        expect(wordStartScore("Log out", "log o")).toBeGreaterThan(0)
        expect(wordStartScore("Remove", "ove")).toBe(0)
        expect(wordStartScore("Hello", "lo")).toBe(0)
    })

    test("letters in order across words never match, as a fuzzy match would", () => {
        expect(wordStartScore("Elena Novak", "env")).toBe(0)
    })

    test("each word of the text is used once", () => {
        expect(wordStartScore("Ann", "an an")).toBe(0)
        expect(wordStartScore("Ann Andrews", "an an")).toBeGreaterThan(0)
    })

    test("a match on an earlier word ranks higher", () => {
        expect(wordStartScore("Overview Dashboard", "over")).toBeGreaterThan(
            wordStartScore("Dashboard Overview", "over")
        )
    })

    test("nothing typed matches nothing", () => {
        expect(wordStartScore("Settings", "  ")).toBe(0)
    })
})

test("words are lowercased, without accents, split at anything but letters and digits", () => {
    expect(wordsOf("José.Ruiz@acme.com")).toEqual([
        "jose",
        "ruiz",
        "acme",
        "com"
    ])
    expect(wordsOf("  API tokens ")).toEqual(["api", "tokens"])
})

describe("matchItems", () => {
    const items = [
        item("Overview"),
        item("Your account", ["Profile", "Notifications"]),
        item("Notifications")
    ]

    test("nothing typed keeps every item, in order", () => {
        expect(titles(matchItems(items, ""))).toEqual([
            "Overview",
            "Your account",
            "Notifications"
        ])
    })

    test("a keyword finds an item, below one whose title matches", () => {
        expect(titles(matchItems(items, "noti"))).toEqual([
            "Notifications",
            "Your account"
        ])
    })

    test("an item that doesn't match is left out", () => {
        expect(titles(matchItems(items, "zz"))).toEqual([])
    })
})

describe("listFor", () => {
    const screens: PaletteGroup = {
        key: "go-to",
        heading: "Go to",
        items: [item("Overview"), item("Settings")]
    }
    const recent: PaletteGroup = {
        key: "recent",
        heading: "Recent",
        untilTyped: true,
        items: [item("Settlement")]
    }
    const you: PaletteGroup = {
        key: "you",
        heading: "You",
        place: "after",
        items: [item("Log out", ["Sign out"])]
    }
    const found = [
        {
            key: "results",
            heading: "Results",
            // Found by the server, whatever the words
            items: [item("Sam Lee"), item("Settle the invoice")]
        }
    ]

    test("nothing typed lists every group, and no results", () => {
        const list = listFor({
            typed: "",
            groups: [recent, screens, you],
            found,
            searching: false
        })
        expect(list.map(({ heading }) => heading)).toEqual([
            "Recent",
            "Go to",
            "You"
        ])
    })

    test("a group listed only once something's typed waits for it", () => {
        const parts: PaletteGroup = {
            key: "settings",
            heading: "Settings",
            onceTyped: true,
            items: [item("Team", ["Settings"])]
        }
        const headings = (typed: string) =>
            listFor({
                typed,
                groups: [recent, screens, parts, you],
                found: [],
                searching: false
            }).map(({ heading }) => heading)
        expect(headings("")).toEqual(["Recent", "Go to", "You"])
        expect(headings("sett")).toEqual(["Go to", "Settings"])
        expect(headings("team")).toEqual(["Settings"])
    })

    test("typed, the groups before, then the results as found, then the groups after", () => {
        const list = listFor({
            typed: "s",
            groups: [recent, screens, you],
            found,
            searching: false
        })
        expect(
            list.map(({ heading, items }) => [heading, titles(items)])
        ).toEqual([
            ["Go to", ["Settings"]],
            ["Results", ["Sam Lee", "Settle the invoice"]],
            ["You", ["Log out"]]
        ])
    })

    test("the groups after wait while a search is still on its way", () => {
        const list = listFor({
            typed: "s",
            groups: [screens, you],
            found: [],
            searching: true
        })
        expect(list.map(({ heading }) => heading)).toEqual(["Go to"])
    })

    test("a group with nothing that matches is left out", () => {
        const list = listFor({
            typed: "zz",
            groups: [screens, you],
            found: [],
            searching: false
        })
        expect(list).toEqual([])
    })

    test("each item is keyed by its group, so the same id in two groups never clashes", () => {
        const list = listFor({
            typed: "",
            groups: [screens, { ...screens, key: "again" }],
            found: [],
            searching: false
        })
        const keys = list.flatMap(({ items }) => items.map(({ key }) => key))
        expect(new Set(keys).size).toBe(keys.length)
    })
})

test("an answer fits what's typed while they're the same words with letters added or taken away", () => {
    expect(sameWords("sam", "sam l")).toBe(true)
    expect(sameWords("sam lee", "sam")).toBe(true)
    expect(sameWords("sam", "pat")).toBe(false)
    expect(sameWords("", "sam")).toBe(false)
})
