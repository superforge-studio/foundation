import { File, Folder, type LucideIcon, Search, UserRound } from "lucide-react"
import { client } from "@/backend/client"
import { FailedRequest, readFailure } from "@/frontend/queries/failures"
import { day } from "../words"
import { APP_KIND_ICONS } from "./app"
import type { PaletteItem, PaletteSearch } from "./items"
import { Snippet } from "./snippet"

// The palette's Results: what the app's search finds for what's typed
// (GET /api/search, backend/search/), every kind someone's role may read
// in one list, the best first. A row is what the result is called, what
// it is with the words around the match, and when it happened, and it
// opens where the admin shows it. A kind gets its icon here, the
// template's, or the app's own in ./app.ts (`APP_KIND_ICONS`).

/** One result, as GET /api/search answers it. */
export type SearchResult = {
    // Its kind, as it's registered: "team_member", "file"
    kind: string
    id: string
    // What it is, in words: "Team member", "Text from them"
    label: string
    title: string
    // The words around the match, what matched between `**`, or null
    // when only its title matched
    snippet: string | null
    // When it happened, as ISO 8601
    at: string | null
    // Where the admin shows it, or null where it has no page for it
    path: string | null
}

/** The template's kinds' icons. */
const TEMPLATE_KIND_ICONS: Readonly<Record<string, LucideIcon>> = {
    team_member: UserRound,
    file: File,
    folder: Folder
}

/** Each kind's icon, the app's own over the template's. */
const KIND_ICONS: Readonly<Record<string, LucideIcon>> = {
    ...TEMPLATE_KIND_ICONS,
    ...APP_KIND_ICONS
}

/**
 * A result as a row, or null for one the admin has no page for, which
 * the palette can't open.
 */
export function resultItem(
    result: SearchResult,
    now: Date
): PaletteItem | null {
    if (result.path === null) {
        return null
    }
    return {
        id: `${result.kind}:${result.id}`,
        title: result.title,
        detail:
            result.snippet === null ? (
                result.label
            ) : (
                <>
                    {result.label} · <Snippet snippet={result.snippet} />
                </>
            ),
        meta: result.at === null ? undefined : day(result.at, now),
        icon: KIND_ICONS[result.kind] ?? Search,
        href: result.path,
        // What it is, never what it says
        track: `palette-result-${result.kind.replaceAll("_", "-")}`
    }
}

/** How many results the palette lists, the best first. */
export const RESULTS_LISTED = 12

/**
 * The palette's Results, GET /api/search: from two characters, since one
 * matches nearly everything. Words that only leave things out ("-wrap")
 * find nothing, as words that match nothing do.
 */
export const RESULTS_SEARCH: PaletteSearch = {
    key: "results",
    heading: "Results",
    shortest: 2,
    about: "Everything you may read is searched by its words.",
    find: async (query, signal) => {
        const response = await client.api.search.$get(
            { query: { q: query, limit: String(RESULTS_LISTED) } },
            { init: { signal } }
        )
        if (response.status === 200) {
            const { results } = await response.json()
            const now = new Date()
            return results.flatMap((result) => resultItem(result, now) ?? [])
        }
        const failure = await readFailure(response)
        if (failure.reason === "nothing-to-find") {
            return []
        }
        throw new FailedRequest(failure)
    }
}
