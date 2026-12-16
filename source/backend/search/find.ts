import { and, type SQL, sql } from "drizzle-orm"
import type { Database } from "@/database"
import { searchQuery, searchRank } from "@/database/search"
import { allows, type Permissions } from "@/utilities/permissions"
import {
    SEARCH_MOST_RESULTS,
    type SearchOrder
} from "@/utilities/schemas/search"
import type { SearchAbout, SearchKind } from "./define"
import { SEARCH_KINDS } from "./kinds"

// The search: what someone typed, matched against every kind of record
// they may read (./kinds.ts), the best match first or the newest, fast
// enough to run as each key is typed. Three queries, whatever it finds:
// what was typed as Postgres's query, the matches, each kind's own few
// before they're ranked together, and how the page's few show, their
// snippets made for them alone. README.md, beside this file, has the
// model.

/**
 * The most of one kind's matches ranked, the newest of them: ranking a
 * match reads its words again, which every match of a common word would
 * take too long for, so the best of a word in most of a table is the best
 * of its newest few hundred. Fewer matches are all ranked.
 */
export const RANKED_MOST = 500

/** What's searched for, as the route takes it. */
export type Search = {
    words: string
    kinds?: string[]
    about?: string
    after?: Date
    before?: Date
    order: SearchOrder
    limit: number
    cursor?: number
}

/** A record found, as the search answers it. */
export type Found = {
    kind: string
    id: string
    label: string
    title: string
    snippet: string | null
    at: Date | null
    path: string | null
    about: SearchAbout | null
}

/** The kinds `permissions` may read: those the search finds for them. */
export function searchableKinds(permissions: Permissions) {
    return SEARCH_KINDS.filter((kind) => allows(permissions, kind.area, "read"))
}

/**
 * What `search` finds, for someone who may do what `permissions` say: a
 * page of results, best or newest first, with where the next starts, or
 * null at the last. `unknown-kind` for a kind there's none of,
 * `not-permitted` for one they may not read, and `nothing-to-find` for
 * words that only leave things out, which would read every row. Words
 * that are all common ones, like "the", are read as names alone.
 */
export async function searchFor(
    database: Database,
    permissions: Permissions,
    search: Search
): AsyncOperationResult<
    { results: Found[]; next_cursor: string | null },
    | { reason: "unknown-kind"; kind: string }
    | { reason: "not-permitted"; kind: string; area: string }
    | { reason: "nothing-to-find" }
> {
    let kinds: SearchKind[]
    if (search.kinds === undefined) {
        kinds = searchableKinds(permissions)
    } else {
        kinds = []
        for (const name of search.kinds) {
            const kind = SEARCH_KINDS.find((each) => each.kind === name)
            if (kind === undefined) {
                return {
                    ok: false,
                    error: { reason: "unknown-kind", kind: name }
                }
            } else if (!allows(permissions, kind.area, "read")) {
                return {
                    ok: false,
                    error: {
                        reason: "not-permitted",
                        kind: name,
                        area: kind.area
                    }
                }
            }
            kinds.push(kind)
        }
    }

    // What was typed, as one query, once: an empty one is only common words,
    // and one whose tree is `T` only leaves things out
    const typed = await database.execute<{ query: string; tree: string }>(
        sql`select typed.query::text as query, querytree(typed.query)::text as tree from (select ${searchQuery(search.words)} as query) as typed`
    )
    const { query: text = "", tree = "" } = typed.rows[0] ?? {}
    if (tree === "T") {
        return { ok: false, error: { reason: "nothing-to-find" } }
    }
    // Only those that can be about a record or have a time, when the search
    // asks for one or a window
    const asked = kinds.filter(
        (kind) =>
            (search.about === undefined || kind.about !== null) &&
            ((search.after === undefined && search.before === undefined) ||
                kind.at !== null)
    )
    if (text === "" || asked.length === 0) {
        return { ok: true, data: { results: [], next_cursor: null } }
    }
    const query = sql`${text}::tsquery`

    // Each kind's best (or newest), as many as the page needs, then all of
    // them in order
    const offset = search.cursor ?? 0
    const wanted = offset + search.limit + 1
    const each = asked.map((kind) => matchesOf(kind, query, search, wanted))
    const order =
        search.order === "best"
            ? sql`rank desc, at desc nulls last, kind, id`
            : sql`at desc nulls last, kind, id`
    const matched = await database.execute<{
        kind: string
        id: string
        at: string | Date | null
    }>(
        sql`select kind, id, at from (${sql.join(each, sql` union all `)}) as matched order by ${order} limit ${search.limit + 1} offset ${offset}`
    )
    const page = matched.rows.slice(0, search.limit)
    const next = offset + search.limit
    const next_cursor =
        matched.rows.length > search.limit && next < SEARCH_MOST_RESULTS
            ? String(next)
            : null

    // How the page's few show, a query for each kind among them
    const shown = new Map<
        string,
        Awaited<ReturnType<SearchKind["show"]>>[number]
    >()
    await Promise.all(
        asked.map(async (kind) => {
            const ids = page
                .filter((row) => row.kind === kind.kind)
                .map((row) => row.id)
            if (ids.length > 0) {
                for (const one of await kind.show(database, ids, query)) {
                    shown.set(`${kind.kind}:${one.id}`, one)
                }
            }
        })
    )
    const results: Found[] = []
    for (const row of page) {
        // One deleted since it matched is left out
        const one = shown.get(`${row.kind}:${row.id}`)
        if (one !== undefined) {
            results.push({
                kind: row.kind,
                id: row.id,
                label: one.label,
                title: one.title,
                snippet: one.snippet,
                at: row.at === null ? null : new Date(row.at),
                path: one.path,
                about: one.about
            })
        }
    }
    return { ok: true, data: { results, next_cursor } }
}

/**
 * One kind's matches, a row each: its kind, ID, when it happened and how
 * well it matched, at most `wanted` of them. The match goes through the
 * kind's search index; then its newest `RANKED_MOST` are ranked and its
 * best kept, or its newest kept, by the search's order. Exported for the
 * test that each kind's match uses its index.
 */
export function matchesOf(
    kind: SearchKind,
    query: SQL,
    search: Search,
    wanted: number
): SQL {
    const at = kind.at === null ? sql`null::timestamptz` : sql`${kind.at}`
    // Found by its own words, or, with tables it's found through too, by
    // any of them, each through its own index, once each, at its best rank
    const through = kind.through ?? []
    let from: SQL
    let matching: SQL | undefined
    let rank: SQL
    if (through.length === 0) {
        from = sql`${kind.from}`
        matching = sql`${kind.vector} @@ ${query}`
        rank = searchRank(kind.vector, query)
    } else {
        const ways = [
            sql`select ${kind.id} as id, ${searchRank(kind.vector, query)} as rank from ${kind.from} where ${kind.vector} @@ ${query}`,
            ...through.map(
                (other) =>
                    sql`select ${other.id} as id, ${searchRank(other.vector, query)} as rank from ${other.from} where ${other.vector} @@ ${query}`
            )
        ]
        from = sql`${kind.from} inner join (select way.id, max(way.rank) as rank from (${sql.join(ways, sql` union all `)}) as way group by way.id) as search_found on search_found.id = ${kind.id}`
        matching = undefined
        rank = sql`search_found.rank`
    }
    // Or every row the join found, for a kind found through other tables
    // with nothing else to narrow it
    const where =
        and(
            matching,
            kind.where,
            search.about === undefined || kind.about === null
                ? undefined
                : sql`${kind.about} = ${search.about}`,
            search.after === undefined
                ? undefined
                : sql`${at} >= ${search.after}`,
            search.before === undefined
                ? undefined
                : sql`${at} < ${search.before}`
        ) ?? sql`true`
    const name = sql`${kind.kind}::text`
    if (search.order === "newest") {
        return sql`(select ${name} as kind, ${kind.id}::text as id, ${at} as at, 0::real as rank from ${from} where ${where} order by ${at} desc nulls last limit ${wanted})`
    } else {
        const ranked = Math.max(RANKED_MOST, wanted)
        return sql`(select * from (select ${name} as kind, ${kind.id}::text as id, ${at} as at, ${rank}::real as rank from ${from} where ${where} order by ${at} desc nulls last limit ${ranked}) as newest order by rank desc limit ${wanted})`
    }
}
