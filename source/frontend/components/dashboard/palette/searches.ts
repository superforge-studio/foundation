import { keepPreviousData, useQueries } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import type { PaletteItem, PaletteSearch } from "./items"
import { type Found, sameWords } from "./match"

// The palette's searches, which the server answers: each asked once typing
// pauses, never for every key, with what it found for the words before
// kept on screen while the answer for these is on its way, if they're the
// same words with letters added or taken away. An answer is kept by what
// it was asked for, so one that arrives late, for words since changed,
// never takes the place of the answer for what's typed now.

/** How long typing pauses before the server is asked. */
export const ASK_AFTER_MS = 150

/** What a search answered, and what it was asked. */
export type Answer = { query: string; items: readonly PaletteItem[] }

/** Where a search stands for what's typed. */
export type SearchState = {
    // What it found, as far as it fits what's typed now
    found: Found
    // Whether its answer for what's typed now is still to come
    searching: boolean
    // Whether its last answer failed, for what's typed now
    failed: boolean
}

/**
 * Where each of `searches` stands for what's `typed`: what it found, and
 * whether it's still searching or failed. Each is asked what's typed once
 * typing has paused for `ASK_AFTER_MS`, and only once it's as long as the
 * search's `shortest`.
 */
export function usePaletteSearches(
    searches: readonly PaletteSearch[],
    typed: string
): SearchState[] {
    const query = askedOf(typed)
    const asked = usePaused(query, ASK_AFTER_MS)
    const answers = useQueries({
        queries: searches.map((search) => ({
            queryKey: ["palette", search.key, asked],
            queryFn: async ({ signal }: { signal: AbortSignal }) => ({
                query: asked,
                items: await search.find(asked, signal)
            }),
            enabled: asksFor(search, asked),
            placeholderData: keepPreviousData,
            // Asked again only if it's typed again a while later
            staleTime: 30_000,
            retry: 1
        }))
    })
    return searches.map((search, index) => {
        const answer = answers[index]
        return stateOf({
            search,
            query,
            asked,
            answer: answer?.data,
            fetching: answer?.isFetching ?? false,
            failed: answer?.isError ?? false
        })
    })
}

/**
 * What's typed, as a search is asked it: from its first word, with a
 * space or more after its last kept as one, since it says that word is
 * finished, where without one the last word is still being typed
 * (GET /api/search reads it as the start of a word).
 */
export function askedOf(typed: string) {
    return typed.trimStart().replace(/\s+$/, " ")
}

/**
 * Whether a search is asked `query` at all: once its letters are as many
 * as its `shortest`.
 */
export function asksFor(search: { shortest?: number }, query: string) {
    return query.trim().length >= Math.max(search.shortest ?? 1, 1)
}

/**
 * Where a search stands for what's typed (`query`), given what's been
 * `asked` of it so far and its last `answer`: what it found, if that
 * answer is for the same words, searching until the answer for `query`
 * itself is in, and failed if that answer failed.
 */
export function stateOf({
    search,
    query,
    asked,
    answer,
    fetching,
    failed
}: {
    search: PaletteSearch
    query: string
    asked: string
    answer: Answer | undefined
    fetching: boolean
    failed: boolean
}): SearchState {
    const asking = asksFor(search, query)
    const fits =
        asking && answer !== undefined && sameWords(answer.query, query)
    return {
        found: {
            key: search.key,
            heading: search.heading,
            items: fits ? answer.items : []
        },
        searching: asking && (asked !== query || fetching),
        failed: asking && asked === query && !fetching && failed
    }
}

/** A value once it's stopped changing for `wait` milliseconds. */
function usePaused<Value>(value: Value, wait: number) {
    const [paused, setPaused] = useState(value)
    useEffect(() => {
        const timer = setTimeout(() => setPaused(value), wait)
        return () => clearTimeout(timer)
    }, [value, wait])
    return paused
}
