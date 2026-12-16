import type { SQL, SQLWrapper } from "drizzle-orm"
import type { AnyPgColumn } from "drizzle-orm/pg-core"
import type { Database } from "@/database"
import type { Area } from "@/utilities/permissions"

// A kind of record the search finds, defined where its feature is, like
// users/search.ts's `team_member`, and listed in ./kinds.ts. Each says
// where its rows are, the vector its table's index is built on, when each
// happened and what it's about, which the search matches, filters and
// orders by, and how a found one shows, which it asks only for the few a
// page returns. README.md, beside this file, has the model.

/** The record a result belongs to, like a message's contact. */
export type SearchAbout = { kind: string; id: string; title: string }

/** How a found record shows, which its kind's `show` answers. */
export type SearchShown = {
    id: string
    // What it is, in a word or a few, which may differ row by row: "File",
    // "Text from them"
    label: string
    // Its title: a file's name, a message's contact's name
    title: string
    // The words around what matched, with each in `**`, or null when its
    // title is what matched (`searchSnippet`, database/search.ts)
    snippet: string | null
    // Where it opens in the admin, or null when no screen shows it
    path: string | null
    about: SearchAbout | null
}

/**
 * Another table a kind's rows are found through, by that table's own
 * search index: a contact through one of their email addresses, kept in a
 * table of its own. Never the kind's own table.
 */
export type SearchThrough = {
    // The table
    from: SQLWrapper
    // Its column with the ID of the kind's row each of its rows is for, of
    // the same type as the kind's `id`: an address's `contact_id`
    id: AnyPgColumn
    // Its words: the very expression its search index is built on
    vector: SQL
}

/** A kind of record the search finds. */
export type SearchKind = {
    // What a result and the `kinds` filter call it, in snake_case: `file`
    kind: string
    // The area whose `read` a role needs to find it (utilities/permissions/)
    area: Area
    // Where its rows are: its table, or its table joined to what its
    // `where`, `at` and `about` read
    from: SQLWrapper
    // Its rows' ID, which a result gives
    id: AnyPgColumn
    // Its words: the very expression its table's search index is built on
    // (database/search.ts), so the match uses the index
    vector: SQL
    // Other tables its rows are found through too, each by its own index,
    // each row once however many ways it's found, ranked by the best
    through?: SearchThrough[]
    // When it happened, which `order=newest`, the window and the order of
    // equal matches go by, or null for a kind with no such time
    at: AnyPgColumn | SQL | null
    // The ID of the record it's about, which `about=` finds, or null
    about: AnyPgColumn | SQL | null
    // Which of its rows are searched at all, or every one
    where?: SQL
    // How the found rows show, by their IDs, in any order: `query` is the
    // query they matched, for their snippets
    show: (
        database: Database,
        ids: string[],
        query: SQL
    ) => Promise<SearchShown[]>
}

/** A kind of record the search finds, as its feature defines it. */
export function defineSearchKind(kind: SearchKind) {
    return kind
}
