import type { QueryKey } from "@tanstack/react-query"
import type { LiveChange, TemplateLiveKind } from "@/backend/live/announce"
import { JOB_REQUESTS_KEY } from "@/frontend/queries/jobs"
import { liveSettingsQuery } from "@/frontend/queries/settings"
import { usersQuery } from "@/frontend/queries/users"
import { APP_LIVE_QUERIES } from "./app"

// What each kind of live change reads again (backend/live/announce.ts):
// the template's kinds here, and this app's own in ./app.ts. Reading a
// query again refetches it where a screen shows it, and marks it stale
// elsewhere, so it's read when a screen next does.

/**
 * What a change of one kind reads again: the keys of the queries that show
 * it, each the start of a key, so `["orders"]` reads every query whose key
 * starts with it. Or a function of the changed thing's ID, null for a
 * change to the kind as a whole, answering them.
 */
export type LiveReads =
    | readonly QueryKey[]
    | ((id: string | null) => readonly QueryKey[])

/**
 * A change as the stream says it: a `LiveChange`, or, while a deploy goes
 * out, one of a kind only the newer deployment has.
 */
export type HeardChange = Pick<LiveChange, "id"> & { kind: string }

/**
 * The template's kinds: `team`, someone logging in, for Settings' Team,
 * `settings`, a live setting changed, for Settings' Preferences and every
 * setting's history, and `job-requests`, a job asked for that needs a
 * person's approval, or one decided, for the page that approves it.
 */
const TEMPLATE_LIVE_QUERIES: Record<TemplateLiveKind, LiveReads> = {
    team: [usersQuery.queryKey],
    settings: [liveSettingsQuery.queryKey],
    "job-requests": [JOB_REQUESTS_KEY]
}

/** What every kind of change reads again, the template's and this app's. */
export const LIVE_QUERIES = { ...TEMPLATE_LIVE_QUERIES, ...APP_LIVE_QUERIES }

/**
 * The keys to read again for these changes, each once, or for
 * `everything`, every kind as a whole: as the stream opens again, or after
 * it missed some. A kind this page doesn't know, said by a newer
 * deployment while a deploy goes out, reads everything, since the page
 * can't tell what it touched.
 */
export function readsFor(
    changes: readonly HeardChange[] | "everything",
    queries: Record<string, LiveReads> = LIVE_QUERIES
) {
    const reads = new Map<string, QueryKey>()
    const add = (each: LiveReads, id: string | null) => {
        for (const key of typeof each === "function" ? each(id) : each) {
            reads.set(JSON.stringify(key), key)
        }
    }
    const unknown =
        changes !== "everything" &&
        changes.some((change) => !Object.hasOwn(queries, change.kind))
    if (changes === "everything" || unknown) {
        for (const each of Object.values(queries)) {
            add(each, null)
        }
    } else {
        for (const change of changes) {
            const each = queries[change.kind]
            if (each !== undefined) {
                add(each, change.id)
            }
        }
    }
    return [...reads.values()]
}
