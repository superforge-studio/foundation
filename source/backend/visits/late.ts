import { and, desc, eq, gte, lte, type SQL, sql } from "drizzle-orm"
import type { Database } from "@/database"
import { analytics_events, analytics_visits } from "@/database/schema"
import { DAY } from "@/utilities/primitives/durations"
import { APP_CLOSING_EVENTS } from "./app"

// What a page says as it closes, which can come long after anything else
// did, from a tab left open for an hour: it's the end of the visit that
// opened the page, never a visit of its own (README.md, "A tab closed
// late").

const events = analytics_events

/**
 * The events that only close a page opened before them: its `leave`, and
 * the app's own that it lists in ./app.ts. One never starts a visit.
 */
export const CLOSING_EVENTS = ["leave", ...APP_CLOSING_EVENTS]

/** How long after its page was viewed a closing event can still join its visit. */
export const CLOSES_WITHIN = 7 * DAY

/** Whether an event named `name` only closes a page opened before it. */
export function isClosing(name: string) {
    return CLOSING_EVENTS.includes(name)
}

/** The names of the closing events, as SQL's list of them, for an `in`. */
export const CLOSING_NAMES = sql.join(
    CLOSING_EVENTS.map((name) => sql`${name}`),
    sql`, `
)

// A closing event the server marked `late`: past the end of its visit by
// more than a visit's gap
const isLate = sql`(${events.name} in (${CLOSING_NAMES}) and (${events.properties} ->> 'late') is not distinct from 'true')`

/**
 * When a visit's last event was, over its events, grouped by visit: a late
 * one left out, since nobody was there until it. Only a visit whose every
 * other event is gone (prune.ts) has nothing else to go by.
 */
export const LAST_EVENT_AT: SQL = sql`coalesce(
    max(${events.occurred_at}) filter (where not ${isLate}),
    max(${events.occurred_at})
)`

/**
 * The visit that opened the page a closing event closes: `visitor_id`'s
 * latest view of `path` at or before `at`, up to a week before it, with
 * when its visit ended. Null when there's none.
 */
export async function visitThatOpened(
    database: Database,
    { visitor_id, path, at }: { visitor_id: string; path: string; at: Date }
) {
    const since = new Date(at.getTime() - CLOSES_WITHIN)
    const [opened] = await database
        .select({
            id: analytics_visits.id,
            ended_at: analytics_visits.ended_at,
            viewed_at: events.occurred_at
        })
        .from(analytics_visits)
        .innerJoin(events, eq(events.visit_id, analytics_visits.id))
        .where(
            and(
                eq(analytics_visits.visitor_id, visitor_id),
                // By the visitor's index: a visit with the view in it ended
                // at the view or after
                gte(analytics_visits.ended_at, since),
                eq(events.name, "view"),
                eq(events.path, path),
                gte(events.occurred_at, since),
                lte(events.occurred_at, at)
            )
        )
        .orderBy(desc(events.occurred_at))
        .limit(1)
    return opened ?? null
}
