import { type SQL, sql } from "drizzle-orm"
import { analytics_events, analytics_visits } from "@/database/schema"
import { APP_UNPROMPTED_EVENTS } from "./app"
import { LAST_EVENT_AT } from "./late"

// Which visits are a robot's: a headless browser that loads a page, runs
// its script and is gone, which `isbot` can't tell by its User-Agent
// (browsers.ts). It's told by what it did, as each visit is worked out
// (summarize.ts), and kept on the visit as `robot`, which every report
// leaves out. Nothing of it is dropped: its events are kept as anyone's,
// and a visit that does more later is worked out again (README.md,
// "Robots").

/** How long a robot's visit lasts at most: under a second */
export const ROBOT_VISIT_UNDER_MS = 1000

/**
 * The events a page sends by itself, with nobody doing anything: its
 * `view`, its `leave` (which counts only with time visible, below), an
 * `error`, and the app's own that it lists in ./app.ts. Any other event, a
 * click of any kind or one of the app's own a person does, is a person's.
 */
export const UNPROMPTED_EVENTS = [
    "view",
    "leave",
    "error",
    ...APP_UNPROMPTED_EVENTS
]

const events = analytics_events

// An event a person did: a `leave` of a page that was visible for some
// time, which a page sends as it hides, or anything but what a page sends
// by itself. `visible_ms` is read only when it's a number, in a nested
// case, since Postgres may cast before it checks an `and`'s other side
const byPerson = sql`case
    when ${events.name} = 'leave' then
        case when jsonb_typeof(${events.properties} -> 'visible_ms') = 'number'
            then (${events.properties} ->> 'visible_ms')::numeric > 0
            else false
        end
    else ${events.name} not in (${sql.join(
        UNPROMPTED_EVENTS.map((name) => sql`${name}`),
        sql`, `
    )})
end`

/**
 * Whether a visit is a robot's, worked out from its events, grouped by
 * visit (summarize.ts): it lasted under a second, from its first event to
 * its last but a tab closed late (late.ts), and none of them was a
 * person's. A visit still open on its first page, whose `leave` hasn't
 * come, reads as a robot's until it does, and is worked out again as it
 * comes.
 */
export const robotOfEvents: SQL<boolean> = sql<boolean>`(
    ${LAST_EVENT_AT} - min(${events.occurred_at}) < make_interval(secs => ${ROBOT_VISIT_UNDER_MS / 1000})
    and not bool_or(${byPerson})
)`

/**
 * The visits a report counts: every one but a robot's. Every report over
 * `analytics_visits`, and over the events of their visits, filters by it,
 * beside `not team` for the business's own people.
 */
export const BY_PEOPLE: SQL<boolean> = sql<boolean>`not ${analytics_visits.robot}`

/**
 * The robots' visits, for a report that shows how many there were beside
 * the people's, in the same window: kept, and counted apart.
 */
export const BY_ROBOTS: SQL<boolean> = sql<boolean>`${analytics_visits.robot}`

/**
 * The visits a report of what's happening now counts: every one but a
 * robot's, and every one with an event since `since`, whatever it looks
 * like so far, since a page still open sends its `leave` only as it's
 * left. A person on their first page right now counts, and so does a
 * robot until `since` passes it.
 */
export function byPeopleOrOpen(since: Date): SQL<boolean> {
    return sql<boolean>`(not ${analytics_visits.robot} or ${analytics_visits.ended_at} >= ${since})`
}
