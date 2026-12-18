import { randomUUID } from "node:crypto"
import { and, desc, eq, isNull, sql } from "drizzle-orm"
import { z } from "zod"
import type { Database } from "@/database"
import { analytics_events, analytics_visits } from "@/database/schema"
import type { Storage } from "@/database/storage"
import { DAY, MINUTE } from "@/utilities/primitives/durations"
import {
    browser_id,
    event_name,
    event_properties,
    page_path
} from "@/utilities/schemas/events"
import type { PageEvent } from "@/utilities/schemas/visits"
import type { VisitorMode } from "@/utilities/visitors"
import type { Locate } from "./location"
import { summarizeVisits } from "./summarize"
import { markTeamVisits, wasTeams } from "./team"
import {
    addressToKeep,
    anonymousVisitor,
    type Consent,
    decideVisitor
} from "./visitors"

// Keeping what happened on the site, in the app's own database
// (`analytics_visits` and `analytics_events`): a visitor's page events,
// each in its visit, and what only the server knows. README.md has the
// rules.

/** How long a visit lasts with nothing happening. */
export const VISIT_GAP = 30 * MINUTE

/**
 * The most events one visit holds: the next starts a new visit, so a visit
 * that's never left, like one a script keeps sending to under one ID, never
 * costs more than this to work out again with each batch. A visitor would
 * need an event every six seconds for eight hours without a break.
 */
export const EVENTS_A_VISIT = 5000

/** How old a page's event can be and still be kept. */
export const OLDEST_PAGE_EVENT = 7 * DAY

// The first key of the advisory lock that keeps one visitor's batches in
// turn, with the visitor's hash as the second: a pair nothing else takes
// (the workflows' gate is 1689, backend/workflows/engine.ts)
const VISITOR_LOCK = 1690

/**
 * One visitor's page events, as their page sent them to /api/visits, with
 * who the server says they are.
 */
export type PageVisit = {
    /** Whom the site remembers (utilities/visitors.ts) */
    mode: VisitorMode
    visitor: {
        /**
         * The ID in their `visitor` cookie, or a new one the site would
         * set: null when it never would, in `never` mode
         */
        id: string | null
        /** What they answered the banner */
        consent: Consent
        /**
         * Whoever of the team is logged in, which makes the visit the
         * team's
         */
        user_id: string | null
        /**
         * Whether one of the team has logged in on this browser, by its
         * `visitor_team` cookie (cookies.ts), logged in now or not: the
         * team's too
         */
        team_browser: boolean
        /**
         * For their country, kept on their visit when they're remembered,
         * and to count them when they aren't
         */
        ip: string
        /** For bots, and what they're on */
        user_agent: string
    }
    /** When the page sent the batch, in milliseconds by the browser's clock */
    sent_at: number
    events: PageEvent[]
}

/**
 * Keeps a visitor's page events, each in its visit, and answers whether
 * the site remembers the visitor, so its server sets, keeps or clears
 * their `visitor` cookie, and whether their page asks them first, by the
 * site's mode, their answer and their country (`decideVisitor`,
 * visitors.ts).
 *
 * A remembered visitor's events are kept under their ID, with whoever is
 * logged in, and their visit with their IP address. One who isn't is kept
 * under the day's hash, with no user and no address. Either's visit is the
 * team's (`team`), and every visit kept under their ID or hash before it,
 * once one of the team is logged in for a batch of it, or has ever logged
 * in on the browser, by its cookie or a visit of theirs kept under the
 * same ID, so a report can leave the business's own people out: `team` in
 * the answer, which the route keeps in the browser's `visitor_team`
 * cookie. Nobody's User-Agent
 * is kept: their country, and what they're on, are read as the visit
 * starts. A bot's events are answered and dropped, and so are events more
 * than a week old.
 */
export async function recordVisit(
    {
        database,
        storage,
        locate
    }: { database: Database; storage: Storage; locate: Locate },
    { mode, visitor, sent_at, events }: PageVisit
) {
    const { browser, place, remembered_id, ask } = decideVisitor(locate, {
        mode,
        visitor
    })
    if (browser === null) {
        return { kept: 0, remembered: false, ask: false, team: false }
    }
    // Whether one of the team sent it, logged in now or on this browser
    // before, remembered or not: it says only that, never who, so it's
    // kept beside the hash too
    const team_now = visitor.user_id !== null || visitor.team_browser
    const answer = { remembered: remembered_id !== null, ask }

    // Each event's time by the server's clock: the browser's, less how far
    // ahead it runs, and never in the future
    const received = Date.now()
    const skew = sent_at - received
    const timed = events
        .map((event) => ({
            ...event,
            occurred_at: new Date(Math.min(event.at - skew, received))
        }))
        .filter(
            (event) =>
                event.occurred_at.getTime() >= received - OLDEST_PAGE_EVENT
        )
        .sort(
            (one, other) =>
                one.occurred_at.getTime() - other.occurred_at.getTime()
        )
    if (timed.length === 0) {
        return { kept: 0, ...answer, team: team_now }
    }

    const visitor_id =
        remembered_id ??
        (await anonymousVisitor(storage, {
            ip: visitor.ip,
            user_agent: visitor.user_agent
        }))
    // A remembered visitor's user and address: one who isn't is only the
    // day's hash, which either beside it would undo
    const user_id = remembered_id === null ? null : visitor.user_id
    const ip_address = remembered_id === null ? null : addressToKeep(visitor.ip)

    const team = await database.transaction(async (transaction) => {
        // One visitor's batches in turn, so two that arrive together, like
        // two tabs', join one visit rather than each starting its own
        await transaction.execute(
            sql`select pg_advisory_xact_lock(${VISITOR_LOCK}, hashtext(${visitor_id}))`
        )
        // The team's too when one of them was ever on a visit kept under
        // this ID, like a browser that logged in before its cookie was
        // set: the visitor is one of the team's browsers
        const team = team_now || (await wasTeams(transaction, visitor_id))

        // Their latest visit, which the first of these events joins when
        // the two are 30 minutes apart or less, and it holds fewer events
        // than the most a visit may
        const [latest] = await transaction
            .select({
                id: analytics_visits.id,
                ended_at: analytics_visits.ended_at
            })
            .from(analytics_visits)
            .where(eq(analytics_visits.visitor_id, visitor_id))
            .orderBy(desc(analytics_visits.ended_at))
            .limit(1)

        // Each event's visit: the one of the event before it, theirs
        // already kept or one of these, or a new one after a gap, or once
        // that one holds the most a visit may
        const started: { id: string; at: Date }[] = []
        const rows: (typeof analytics_events.$inferInsert)[] = []
        let joins_latest = false
        let current =
            latest === undefined
                ? null
                : {
                      id: latest.id,
                      at: latest.ended_at.getTime(),
                      held: await eventsHeld(transaction, latest.id)
                  }
        for (const event of timed) {
            const at = event.occurred_at.getTime()
            if (
                current !== null &&
                Math.abs(at - current.at) <= VISIT_GAP &&
                current.held < EVENTS_A_VISIT
            ) {
                current = { id: current.id, at, held: current.held + 1 }
                joins_latest ||= current.id === latest?.id
            } else {
                current = { id: randomUUID(), at, held: 1 }
                started.push({ id: current.id, at: event.occurred_at })
            }
            rows.push({
                source: "browser",
                name: event.name,
                visit_id: current.id,
                visitor_id,
                user_id,
                path: event.path,
                properties: event.properties,
                occurred_at: event.occurred_at
            })
        }

        // The visits these events start, with where the visitor is and what
        // they're on, read now and kept in place of the User-Agent they were
        // read from, and a remembered visitor's address
        if (started.length > 0) {
            await transaction.insert(analytics_visits).values(
                started.map(({ id, at }) => ({
                    id,
                    visitor_id,
                    anonymous: remembered_id === null,
                    user_id,
                    team,
                    // Until the visit is worked out from its events, below
                    started_at: at,
                    ended_at: at,
                    ip_address,
                    country: place?.country ?? null,
                    region: place?.region ?? null,
                    city: place?.city ?? null,
                    device: browser.device,
                    browser: browser.browser,
                    os: browser.os
                }))
            )
        }
        // A visit they began logged out, and have logged in during
        if (latest !== undefined && joins_latest && user_id !== null) {
            await transaction
                .update(analytics_visits)
                .set({ user_id })
                .where(
                    and(
                        eq(analytics_visits.id, latest.id),
                        isNull(analytics_visits.user_id)
                    )
                )
        }
        // One of the team's browsers: every visit kept under it is the
        // team's for good, however it began and though they log out, and
        // so is everything it did as a visitor before they logged in
        if (team) {
            await markTeamVisits(transaction, visitor_id)
        }
        await transaction.insert(analytics_events).values(rows)
        await summarizeVisits(transaction, [
            ...(latest !== undefined && joins_latest ? [latest.id] : []),
            ...started.map((visit) => visit.id)
        ])
        return team
    })
    return { kept: timed.length, ...answer, team }
}

// How many events `visit_id` holds, counted no further than the most a
// visit may, by the index on a visit's events, so it costs the same
// however many a script tried to give it
async function eventsHeld(database: Database, visit_id: string) {
    const counted = database
        .select({ one: sql`1`.as("one") })
        .from(analytics_events)
        .where(eq(analytics_events.visit_id, visit_id))
        .limit(EVENTS_A_VISIT)
        .as("counted")
    const [held] = await database
        .select({ count: sql<number>`count(*)::integer` })
        .from(counted)
    return held?.count ?? 0
}

/**
 * Something that happened which only the server knows, like a sign-up, a
 * booking or a payment: its name, and whatever else is known of it. `at`
 * is when it happened, now when it's left out; `user_id` whoever it's
 * about; `visitor_id` the ID in their `visitor` cookie, when the server has
 * it, which joins the event to their visits.
 */
export const server_event = z.object({
    name: event_name,
    at: z.date().optional(),
    path: page_path.optional(),
    visitor_id: browser_id.optional(),
    user_id: z.uuid().optional(),
    properties: event_properties.optional()
})
export type ServerEvent = z.input<typeof server_event>

/**
 * Keeps what the server says happened, and answers how many events it
 * kept. One that isn't an event's shape is a bug where it's recorded, so
 * it throws, as a database that's down does. An event is never worth
 * failing a request over: where a person is waiting, catch what this
 * throws and log it.
 */
export async function recordEvents(database: Database, events: ServerEvent[]) {
    const now = new Date()
    const rows = z
        .array(server_event)
        .parse(events)
        .map((event) => ({
            source: "server" as const,
            name: event.name,
            visitor_id: event.visitor_id ?? null,
            user_id: event.user_id ?? null,
            path: event.path ?? null,
            properties: event.properties ?? {},
            occurred_at: event.at ?? now
        }))
    if (rows.length > 0) {
        await database.insert(analytics_events).values(rows)
    }
    return rows.length
}
