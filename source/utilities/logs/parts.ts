import { SECRET } from "./names.ts"

// Hiding part of a text (./secrets.ts), from where a pattern says a secret
// could start to where the code says it ends. Node runs this file from
// source, for source/tracing.ts, so it imports nothing by `@/`.

/** Where a part of a text starts, and where it ends. */
export type Part = readonly [start: number, end: number]

/**
 * `text` with a part of it hidden from each place `starts` matches, where
 * `partFrom` finds one there.
 */
export function hidden(
    text: string,
    starts: RegExp,
    partFrom: (found: RegExpExecArray) => Part | undefined
) {
    let kept = ""
    let from = 0
    for (const found of text.matchAll(starts)) {
        // One inside what's hidden already is gone
        const part = found.index < from ? undefined : partFrom(found)
        if (part !== undefined) {
            kept += `${text.slice(from, part[0])}${SECRET}`
            from = part[1]
        }
    }
    return kept + text.slice(from)
}

/** Where what a pattern found ends. */
export function endOf(found: RegExpExecArray) {
    return found.index + found[0].length
}

/** From `start` to where `ending` next is, or to the text's end. */
export function upTo(text: string, ending: string, start: number): Part {
    const end = text.indexOf(ending, start)
    return [start, end === -1 ? text.length : end]
}

/** The word that starts at `start`. */
export function wordAt(text: string, start: number): Part {
    const word = /[^\s"'<>&,;]*/y
    word.lastIndex = start
    word.test(text)
    return [start, word.lastIndex]
}
