import { z } from "zod"

// The search (backend/search/): what `GET /api/search` takes, the same
// for the admin's palette, Claude through the app's MCP, and a script.

/** The most characters a search's words are. */
export const SEARCH_QUERY_MOST = 200

/** How many results a page has unless it says, and at most. */
export const SEARCH_PAGE = 20
export const SEARCH_PAGE_MOST = 50

/**
 * The deepest a search's pages go: its thousandth result. Past it, a
 * search wants better words, not another page.
 */
export const SEARCH_MOST_RESULTS = 1_000

/** The orders results come in: the best match first, or the newest. */
export const SEARCH_ORDERS = ["best", "newest"] as const

export type SearchOrder = (typeof SEARCH_ORDERS)[number]

/** A kind of record the search finds, as its result names it: `file`. */
export const search_kind = z
    .string()
    .regex(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/, "A kind is snake_case")

// A comma-separated list, each named once
const kinds_list = z
    .string()
    .transform((list) => [
        ...new Set(
            list
                .split(",")
                .map((kind) => kind.trim())
                .filter((kind) => kind !== "")
        )
    ])
    .pipe(
        z.array(search_kind).min(1, "Name a kind to search, or leave kinds out")
    )

/** Where a search's next page starts, as its last page gave it. */
export const search_cursor = z
    .string()
    .regex(/^[1-9][0-9]{0,3}$/, "A cursor is what a search's next_cursor gave")
    .transform(Number)
    .pipe(z.number().int().min(1).max(SEARCH_MOST_RESULTS))

/**
 * What a search takes: its words (`q`), as someone types them, the last
 * a prefix while nothing comes after it; the kinds to find, every one the
 * person may read unless it says; only what's about one record
 * (`about`, a contact's ID, say); a window of when it happened; the
 * order; a page's size; and where the page starts.
 */
export const search_query = z
    .object({
        // Never trimmed: a space after the last word says it's finished,
        // so it isn't a prefix any more
        q: z
            .string()
            .max(SEARCH_QUERY_MOST)
            .refine((q) => q.trim() !== "", "Give words to search for"),
        kinds: kinds_list.optional(),
        about: z.uuid().optional(),
        after: z.iso
            .datetime({ offset: true })
            .transform((value) => new Date(value))
            .optional(),
        before: z.iso
            .datetime({ offset: true })
            .transform((value) => new Date(value))
            .optional(),
        order: z.enum(SEARCH_ORDERS).default("best"),
        limit: z
            .string()
            .regex(/^[0-9]{1,2}$/, "A limit is a number")
            .transform(Number)
            .pipe(z.number().int().min(1).max(SEARCH_PAGE_MOST))
            .default(SEARCH_PAGE),
        cursor: search_cursor.optional()
    })
    .refine(
        ({ after, before }) =>
            after === undefined || before === undefined || after < before,
        { message: "after comes before before", path: ["after"] }
    )

export type SearchQuery = z.infer<typeof search_query>
