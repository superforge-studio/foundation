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
import { isClosing, visitThatOpened } from "./late"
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
 * than a week old, and a page's `leave` that comes long after the visit that
 * opened the page, when there's no such visit (late.ts).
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
            // `late` on a closing event is the server's to say, below
            properties: isClosing(event.name)
                ? withoutLate(event.properties)
                : event.properties,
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

    const { team, kept } = await database.transaction(async (transaction) => {
        // One visitor's batches in turn, so two that arrive together, like
        // two tabs', join one visit rather than each starting its own
        await lockVisitor(transaction, visitor_id)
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
        // that one holds the most a visit may. What only closes a page
        // never starts one: past the gap it joins the visit that opened
        // the page, marked `late` when that had ended, or is dropped when
        // there's none, and the next event is as far from the one before
        // it as if it hadn't come (late.ts).
        const started: { id: string; at: Date }[] = []
        const rows: (typeof analytics_events.$inferInsert)[] = []
        // Every visit these join or start: when it ended, late events
        // aside, and how many events it holds
        const visits = new Map<string, { ended: number; held: number }>()
        let joins_latest = false
        let current: { id: string; at: number } | null = null
        if (latest !== undefined) {
            const ended = latest.ended_at.getTime()
            const held = await eventsHeld(transaction, latest.id)
            visits.set(latest.id, { ended, held })
            current = { id: latest.id, at: ended }
        }
        for (const event of timed) {
            const at = event.occurred_at.getTime()
            const visit = current === null ? undefined : visits.get(current.id)
            let visit_id: string
            let late = false
            if (
                current !== null &&
                visit !== undefined &&
                Math.abs(at - current.at) <= VISIT_GAP &&
                visit.held < EVENTS_A_VISIT
            ) {
                visit_id = current.id
                visit.ended = Math.max(visit.ended, at)
                visit.held += 1
                current = { id: visit_id, at }
                joins_latest ||= visit_id === latest?.id
            } else if (isClosing(event.name)) {
                const opened = await openedIn(transaction, {
                    visitor_id,
                    event,
                    rows
                })
                if (opened === null) {
                    continue
                }
                const joined = visits.get(opened.id) ?? {
                    ended: opened.ended_at.getTime(),
                    held: await eventsHeld(transaction, opened.id)
                }
                if (joined.held >= EVENTS_A_VISIT) {
                    continue
                }
                visit_id = opened.id
                late = at - joined.ended > VISIT_GAP
                visits.set(visit_id, {
                    ended: late ? joined.ended : Math.max(joined.ended, at),
                    held: joined.held + 1
                })
            } else {
                visit_id = randomUUID()
                visits.set(visit_id, { ended: at, held: 1 })
                current = { id: visit_id, at }
                started.push({ id: visit_id, at: event.occurred_at })
            }
            rows.push({
                source: "browser",
                name: event.name,
                visit_id,
                visitor_id,
                user_id,
                path: event.path,
                properties: late
                    ? { ...event.properties, late: true }
                    : event.properties,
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
        if (rows.length > 0) {
            await transaction.insert(analytics_events).values(rows)
            await summarizeVisits(transaction, [
                ...new Set(rows.flatMap((row) => row.visit_id ?? []))
            ])
        }
        return { team, kept: rows.length }
    })
    return { kept, ...answer, team }
}

// The visit that opened the page `event` closes: the one with the latest
// view of its path before it, in `rows`, this batch's so far, or kept
// already. One of this batch's own has no end to read yet: `visits` has it.
async function openedIn(
    database: Database,
    {
        visitor_id,
        event,
        rows
    }: {
        visitor_id: string
        event: { path: string; occurred_at: Date }
        rows: (typeof analytics_events.$inferInsert)[]
    }
): Promise<{ id: string; ended_at: Date } | null> {
    const viewed = rows
        .filter((row) => row.name === "view" && row.path === event.path)
        .at(-1)
    const kept = await visitThatOpened(database, {
        visitor_id,
        path: event.path,
        at: event.occurred_at
    })
    if (
        viewed?.visit_id != null &&
        (kept === null || viewed.occurred_at >= kept.viewed_at)
    ) {
        return { id: viewed.visit_id, ended_at: viewed.occurred_at }
    } else {
        return kept
    }
}

// An event's properties without `late`, which only the server says
function withoutLate({ late: _, ...properties }: PageEvent["properties"]) {
    return properties
}

/**
 * Holds `visitor_id`'s visits until the transaction ends, so nothing else
 * that takes the same lock changes them meanwhile.
 */
export async function lockVisitor(database: Database, visitor_id: string) {
    await database.execute(
        sql`select pg_advisory_xact_lock(${VISITOR_LOCK}, hashtext(${visitor_id}))`
    )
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
