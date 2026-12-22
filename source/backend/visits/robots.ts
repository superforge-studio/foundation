import { type SQL, sql } from "drizzle-orm"
import { analytics_events, analytics_visits } from "@/database/schema"
import { MINUTE } from "@/utilities/primitives/durations"
import {
    APP_ARRIVAL_EVENTS,
    APP_KNOWN_VISITS,
    APP_UNPROMPTED_EVENTS
} from "./app"
import { LAST_EVENT_AT } from "./late"

// Which visits are a robot's: a headless browser that loads a page, runs
// its script and is gone, or one that stays where nobody can see it, like
// an ad platform's reviewer, which `isbot` can't tell by its User-Agent
// (browsers.ts). It's told by what it did, by a screen no real visitor is
// expected to have, or by pages that were never on screen, as each visit is
// worked out (summarize.ts), and kept on the visit as `robot`, which every
// report leaves out. Nothing of it is dropped: its events are kept as
// anyone's, and a visit that does more later is worked out again
// (README.md, "Robots").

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

// A click of any kind, which a script makes as readily as a person
const CLICKS = ["click", "rage-click", "dead-click"]

const events = analytics_events

// Events' names, as SQL's list of them, for an `in`
function namesOf(names: string[]) {
    return sql.join(
        names.map((name) => sql`${name}`),
        sql`, `
    )
}

/**
 * The screen a browser run by a script has unless it's told otherwise. A
 * person's could be, on a very old computer or a remote one, so a visit
 * with anything in `known` below is never marked for it.
 */
export const ROBOT_SCREEN = "800x600"

/**
 * How many CSS pixels the shorter side of a screen is, at least, for an
 * iPhone to be a robot's saying it's one: the largest iPhone's is well
 * under it, whichever way it's held and folded or not.
 *
 * Only an iPhone's. An Android phone's own screen is as small, but one
 * plugged into a monitor says the monitor's size (Samsung DeX, Android's
 * desktop mode) and may still say it's a phone, and an old app that opens
 * pages inside itself may say its size in real pixels, 1080 or more. Those
 * are people.
 */
export const NO_IPHONE_FROM = 1000

/**
 * How long before a visit's first event or after its last the server can
 * say something happened in its browser, like a form sent, for it to be
 * that visit's: as long as a visit lasts with nothing happening.
 */
export const SERVER_EVENT_WITHIN = 30 * MINUTE

// How long a `leave` says its page was visible, or null when it doesn't,
// and for any other event. Read only when it's a number, in a case, since
// Postgres may cast before it checks an `and`'s other side
const visibleMs = sql`case
    when ${events.name} = 'leave' and jsonb_typeof(${events.properties} -> 'visible_ms') = 'number'
    then (${events.properties} ->> 'visible_ms')::numeric
end`

// An event a person did: a `leave` of a page that was visible for some
// time, which a page sends as it hides, or anything but what a page sends
// by itself
const byPerson = sql`case
    when ${events.name} = 'leave' then coalesce(${visibleMs} > 0, false)
    else ${events.name} not in (${namesOf(UNPROMPTED_EVENTS)})
end`

// What a visit's events say of whether it's a robot's, grouped by visit, a
// column each for `isRobot` below (summarize.ts)

/**
 * It lasted under a second, from its first event to its last but a tab
 * closed late (late.ts), and none of them was a person's. A visit still
 * open on its first page, whose `leave` hasn't come, reads as a robot's
 * until it does, and is worked out again as it comes.
 */
export const goneAtOnce: SQL<boolean> = sql<boolean>`(
    ${LAST_EVENT_AT} - min(${events.occurred_at}) < make_interval(secs => ${ROBOT_VISIT_UNDER_MS / 1000})
    and not bool_or(${byPerson})
)`

// The screen a page said it was on as it was landed on, like `1920x1080`,
// in CSS pixels, or null for any other event
const screen = sql`case when ${events.name} = 'view' then ${events.properties} ->> 'screen' end`

/** Every screen its pages said is `ROBOT_SCREEN`, and one did. */
export const onRobotScreen: SQL<boolean> = sql<boolean>`coalesce(bool_and(${screen} = ${ROBOT_SCREEN}), false)`

/**
 * Every screen its pages said is too large for an iPhone's, and one did.
 * By the shorter side, so it's the same whichever way the phone is held.
 * One that isn't two numbers says nothing.
 */
export const onNoIphonesScreen: SQL<boolean> = sql<boolean>`coalesce(bool_and(
    case when ${screen} ~ '^[0-9]{1,5}x[0-9]{1,5}$' then
        least(split_part(${screen}, 'x', 1)::integer, split_part(${screen}, 'x', 2)::integer) >= ${NO_IPHONE_FROM}
    end
), false)`

/**
 * Nobody ever saw it: every page it viewed or clicked on was left, and none
 * was on screen for a moment. A page says so with a `visible_ms` of exactly
 * 0 (frontend/visitors/record.ts): any other number is a page that was on
 * screen, even one below 0, which a clock set back meanwhile makes, and a
 * `leave` with none says nothing.
 *
 * A page that hasn't been left says nothing either, since someone may be
 * looking at it now: the tab a person is on, with another opened behind it
 * and closed unseen, or the page they were sent on to at once. So there's
 * a `leave` for each `view`, since the same page can be open in two tabs,
 * and one for each page viewed or clicked on, since a click can be on a
 * page viewed in the visit before. Only views and clicks are asked for,
 * since what a page sends by itself as it loads can go before the script
 * knows its path.
 */
export const neverSeen: SQL<boolean> = sql<boolean>`(
    count(*) filter (where ${visibleMs} <> 0) = 0
    and count(*) filter (where ${visibleMs} = 0) >= count(*) filter (where ${events.name} = 'view')
    and coalesce(
        array_agg(distinct ${events.path}) filter (where ${events.name} in (${namesOf(["view", ...CLICKS])}))
        <@ array_agg(distinct ${events.path}) filter (where ${visibleMs} = 0),
        false
    )
)`

/**
 * It has one of the app's own events that a person does (`track()`), like a
 * form started or a question answered. Not a click, which a script makes
 * as readily, nor what a page sends by itself or what only brings a
 * visitor (`APP_ARRIVAL_EVENTS`, ./app.ts).
 */
export const didAppsOwn: SQL<boolean> = sql<boolean>`bool_or(${events.name} not in (${namesOf([...UNPROMPTED_EVENTS, ...CLICKS, ...APP_ARRIVAL_EVENTS])}))`

/**
 * Whether a visit in `analytics_visits` is a robot's, from what its events
 * say (above) and what's known of it: it was gone at once, or its screen
 * is a robot's, or it says it's an iPhone on a screen no iPhone has, or
 * nobody ever saw it. All but the first never mark one with a sign of a
 * real person: someone logged in, on it or ever on its browser (`team`),
 * one of the app's own events a person does, something the server says
 * happened in its browser at the time, like a form sent, or what the app
 * knows (`APP_KNOWN_VISITS`, ./app.ts). Where the visitor is never counts.
 */
export function isRobot(visit: {
    gone_at_once: SQL
    on_robot_screen: SQL
    on_no_iphones_screen: SQL
    never_seen: SQL
    did_apps_own: SQL
    started_at: SQL
    ended_at: SQL
}): SQL<boolean> {
    const within = sql`make_interval(secs => ${SERVER_EVENT_WITHIN / 1000})`
    const known = sql.join(
        [
            sql`${analytics_visits.user_id} is not null`,
            sql`${analytics_visits.team}`,
            visit.did_apps_own,
            ...APP_KNOWN_VISITS,
            sql`exists (
                select 1 from ${events} as happened
                where happened.source = 'server'
                    and ${APP_ARRIVAL_EVENTS.length === 0 ? sql`true` : sql`happened.name not in (${namesOf(APP_ARRIVAL_EVENTS)})`}
                    and happened.visitor_id = ${analytics_visits.visitor_id}
                    and happened.occurred_at >= ${visit.started_at} - ${within}
                    and happened.occurred_at <= ${visit.ended_at} + ${within}
            )`
        ],
        sql` or `
    )
    // In nested cases, so what's known is looked up only for the few
    // visits on such a screen, or that nobody saw
    return sql<boolean>`case
        when ${visit.gone_at_once} then true
        when ${visit.on_robot_screen} or (
            ${visit.on_no_iphones_screen}
            and ${analytics_visits.device} is not distinct from 'mobile'
            and ${analytics_visits.os} is not distinct from 'iOS'
        ) or ${visit.never_seen} then (${known}) is not true
        else false
    end`
}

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
