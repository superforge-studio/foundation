import type { PaletteGroup, PaletteItem } from "./items"

// How the palette matches what's typed, and what it lists for it: the
// groups that go before the searches' results, matched in the browser as
// each key is typed, then the results, in the server's order, then the
// groups that wait for them. Pure, so tests/match.test.ts runs it in Node.

/** An item as the palette lists it, with its key across the palette. */
export type ListedItem = PaletteItem & { key: string }

/** A group as the palette lists it: its items that match, in order. */
export type ListedGroup = {
    key: string
    heading: string
    items: readonly ListedItem[]
}

/** What a search has found for what's typed. */
export type Found = {
    key: string
    heading: string
    items: readonly PaletteItem[]
}

/**
 * What the palette lists for what's `typed`: the groups that go `before`
 * the results, each matching item ranked by how well it matches, then
 * what the searches have `found`, as the server ranked it, then the
 * groups that go after, once no search is still `searching` for it. A
 * group left with nothing is left out. Nothing typed lists every item of
 * every group in its own order but those listed only once something is
 * (`onceTyped`), and no results.
 */
export function listFor({
    typed,
    groups,
    found,
    searching
}: {
    typed: string
    groups: readonly PaletteGroup[]
    found: readonly Found[]
    searching: boolean
}): ListedGroup[] {
    const query = typed.trim()
    const typing = query !== ""
    const matched = (group: PaletteGroup) =>
        listed(group.key, group.heading, matchItems(group.items, query))
    const listedNow = (group: PaletteGroup) =>
        typing ? group.untilTyped !== true : group.onceTyped !== true
    const before = groups
        .filter(
            (group) =>
                (group.place ?? "before") === "before" && listedNow(group)
        )
        .map(matched)
    const results = typing
        ? found.map((search) =>
              listed(`found-${search.key}`, search.heading, search.items)
          )
        : []
    const after =
        typing && searching
            ? []
            : groups
                  .filter(
                      (group) => group.place === "after" && listedNow(group)
                  )
                  .map(matched)
    return [...before, ...results, ...after].filter(
        (group) => group.items.length > 0
    )
}

// A group as it's listed, each item keyed by its group and its id
function listed(
    key: string,
    heading: string,
    items: readonly PaletteItem[]
): ListedGroup {
    return {
        key,
        heading,
        items: items.map((item) => ({ ...item, key: `${key}:${item.id}` }))
    }
}

/**
 * The items that match `query`, best first, and in their own order where
 * they match as well: every item while nothing is typed.
 */
export function matchItems(
    items: readonly PaletteItem[],
    query: string
): PaletteItem[] {
    if (query.trim() === "") {
        return [...items]
    }
    return items
        .map((item, index) => ({
            item,
            index,
            score: wordStartScore(
                [item.title, ...(item.keywords ?? [])].join(" "),
                query
            )
        }))
        .filter(({ score }) => score > 0)
        .sort(
            (one, other) => other.score - one.score || one.index - other.index
        )
        .map(({ item }) => item)
}

/**
 * How well what's typed matches a text by the starts of its words, from 0
 * (not at all) to 1. Each word typed has to start one of the text's, a
 * word each, so "set" finds "Settings" and "log o" finds "Log out", but
 * "ove" never finds "Remove", nor "lo" "Hello". Words earlier in the text
 * rank higher, so an item's title, which comes before its keywords,
 * outranks them.
 */
export function wordStartScore(text: string, search: string) {
    const typed = wordsOf(search)
    if (typed.length === 0) {
        return 0
    }
    const words = wordsOf(text)
    const used = new Set<number>()
    let score = 1
    for (const term of typed) {
        const at = words.findIndex(
            (word, index) => !used.has(index) && word.startsWith(term)
        )
        if (at === -1) {
            return 0
        }
        used.add(at)
        score -= at / 100
    }
    return Math.max(score, 0.01)
}

/**
 * A text's words, lowercased and without accents, split at anything that
 * isn't a letter or a digit: "José.Ruiz@acme.com" is "jose", "ruiz",
 * "acme" and "com".
 */
export function wordsOf(text: string) {
    return text
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word !== "")
}

/**
 * Whether what was asked and what's typed now are the same words with
 * letters added or taken away, so what was found for one still fits the
 * other while its own answer is on its way: never another search's.
 */
export function sameWords(asked: string, typed: string) {
    const was = asked.trim().toLowerCase()
    const now = typed.trim().toLowerCase()
    return was !== "" && now !== "" && (was.includes(now) || now.includes(was))
}
