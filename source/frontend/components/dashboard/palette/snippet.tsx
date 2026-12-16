// The words around where a search result matched, as the server sends
// them, what matched between `**`, drawn on a row's one line with what
// matched in the row's own color and weight (./results.tsx).

/** A run of a snippet's words, and whether they're what matched. */
export type SnippetPart = { text: string; matched: boolean }

/**
 * A snippet's words as parts, each marked if it matched: what's between
 * a pair of `**`. A last `**` with no pair is read as written.
 */
export function snippetParts(snippet: string): SnippetPart[] {
    const pieces = snippet.split("**")
    // An even count of `**` leaves an odd count of pieces; otherwise the
    // last `**` opened nothing, and is put back
    const paired =
        pieces.length % 2 === 1
            ? pieces
            : [
                  ...pieces.slice(0, -2),
                  `${pieces.at(-2) ?? ""}**${pieces.at(-1) ?? ""}`
              ]
    return paired
        .map((text, index) => ({ text, matched: index % 2 === 1 }))
        .filter((part) => part.text !== "")
}

/** How much of what's before the first match a row keeps, at most. */
const LEAD_KEPT = 24

/**
 * The parts with what comes before the first match cut to its last few
 * words, after an ellipsis, so the match shows on a row's one line. A
 * snippet with no match in it, as when only a result's title matched,
 * is kept from its start.
 */
export function leadTrimmed(parts: readonly SnippetPart[]): SnippetPart[] {
    const [lead, ...rest] = parts
    if (
        lead === undefined ||
        lead.matched ||
        rest.length === 0 ||
        lead.text.length <= LEAD_KEPT
    ) {
        return [...parts]
    }
    const tail = lead.text.slice(-LEAD_KEPT)
    // From the start of a word, unless the tail is all one word
    const space = tail.indexOf(" ")
    const kept = space === -1 ? tail : tail.slice(space + 1)
    return [{ text: `…${kept}`, matched: false }, ...rest]
}

/** A snippet, what matched in the row's own color and weight. */
export function Snippet({ snippet }: { snippet: string }) {
    return (
        <>
            {leadTrimmed(snippetParts(snippet)).map((part, index) =>
                part.matched ? (
                    <mark
                        // Parts never move, so their place is their key
                        // biome-ignore lint/suspicious/noArrayIndexKey: as above
                        key={index}
                        className="bg-transparent font-medium text-foreground"
                    >
                        {part.text}
                    </mark>
                ) : (
                    // biome-ignore lint/suspicious/noArrayIndexKey: as above
                    <span key={index}>{part.text}</span>
                )
            )}
        </>
    )
}
