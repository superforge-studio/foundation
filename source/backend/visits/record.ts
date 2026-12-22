import { randomUUID } from "node:crypto"
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm"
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
import { APP_ARRIVAL_EVENTS } from "./app"
import { isClosing, visitThatOpened } from "./late"
import type { Locate } from "./location"
import { judgeVisitsAgain, summarizeVisits } from "./summarize"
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

// The first key of the lock that keeps one batch sent twice in turn, with
// its first event's ID as the second
const BATCH_LOCK = 1691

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
        /**
         * Whether `id` is new, made for this batch, since the browser sent
         * no `visitor` cookie
         */
        id_is_new?: boolean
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
 *
 * An event is kept once, by its ID, however often a page sends it: a page
 * sends a batch again when its answer never came, though it may have been
 * kept. `visitor_id` in the answer is the remembered visitor's, which their
 * cookie holds: the ID given, or, for a first batch sent again before any
 * answer set the cookie, the one its first copy was kept under.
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
        return {
            kept: 0,
            remembered: false,
            visitor_id: null,
            ask: false,
            team: false
        }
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
        return {
            kept: 0,
            ...answer,
            visitor_id: remembered_id,
            team: team_now
        }
    }

    const given_id =
        remembered_id ??
        (await anonymousVisitor(storage, {
            ip: visitor.ip,
            user_agent: visitor.user_agent
        }))
    // A remembered visitor's user and address: one who isn't is only the
    // day's hash, which either beside it would undo
    const user_id = remembered_id === null ? null : visitor.user_id
    const ip_address = remembered_id === null ? null : addressToKeep(visitor.ip)

    const kept_as = await database.transaction(async (transaction) => {
        // A browser with no cookie yet that sends its first batch twice is
        // one visitor, though each copy came with an ID of its own
        const visitor_id =
            remembered_id !== null && visitor.id_is_new === true
                ? await firstCopysVisitor(transaction, events, given_id)
                : given_id
        // One visitor's batches in turn, so two that arrive together, like
        // two tabs', join one visit rather than each starting its own
        await lockVisitor(transaction, visitor_id)
        // The team's too when one of them was ever on a visit kept under
        // this ID, like a browser that logged in before its cookie was
        // set: the visitor is one of the team's browsers
        const team = team_now || (await wasTeams(transaction, visitor_id))

        // What's kept already is dropped here, before anything is worked out
        // from it, so a batch sent again an hour later never starts a visit
        const fresh = await notKept(transaction, timed)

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
        for (const event of fresh) {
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
                id: event.id ?? randomUUID(),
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
        const inserted = await insertOnce(transaction, rows)
        const joined = new Set(inserted.flatMap((row) => row.visit_id ?? []))
        // A visit none of whose events were kept, since another visitor sent
        // them a moment before, never happened
        const empty = started.filter(({ id }) => !joined.has(id))
        if (empty.length > 0) {
            await transaction.delete(analytics_visits).where(
                inArray(
                    analytics_visits.id,
                    empty.map(({ id }) => id)
                )
            )
        }
        if (joined.size > 0) {
            await summarizeVisits(transaction, [...joined])
        }
        return { visitor_id, team, kept: inserted.length }
    })
    return {
        kept: kept_as.kept,
        ...answer,
        visitor_id: remembered_id === null ? null : kept_as.visitor_id,
        team: kept_as.team
    }
}

// The visitor a first batch belongs to, sent by a browser with no cookie:
// whoever its first copy was kept under, or `given_id`. A page that's left
// while its first batch is on its way sends it again, at once, before the
// first answer could set the cookie, so the two take turns on the batch's
// first event. Only a remembered visitor's, from the last half hour, and
// only for the very events the browser itself made.
async function firstCopysVisitor(
    database: Database,
    events: PageEvent[],
    given_id: string
) {
    const ids = events.flatMap((event) => event.id ?? [])
    const [first] = ids
    if (first === undefined) {
        return given_id
    }
    await database.execute(
        sql`select pg_advisory_xact_lock(${BATCH_LOCK}, hashtext(${first}))`
    )
    const [copy] = await database
        .select({ visitor_id: analytics_visits.visitor_id })
        .from(analytics_events)
        .innerJoin(
            analytics_visits,
            eq(analytics_visits.id, analytics_events.visit_id)
        )
        .where(
            and(
                inArray(analytics_events.id, ids),
                eq(analytics_visits.anonymous, false),
                gte(
                    analytics_events.occurred_at,
                    new Date(Date.now() - VISIT_GAP)
                )
            )
        )
        .limit(1)
    return copy?.visitor_id ?? given_id
}

// `events` without those kept already, by their IDs, whoever they were kept
// under, and without a second of the same ID. One with no ID, from a page
// opened before events had one, can't be told, so it stays.
async function notKept<Event extends { id?: string | undefined }>(
    database: Database,
    events: Event[]
) {
    const ids = events.flatMap((event) => event.id ?? [])
    if (ids.length === 0) {
        return events
    }
    const kept = await database
        .select({ id: analytics_events.id })
        .from(analytics_events)
        .where(inArray(analytics_events.id, ids))
    const seen = new Set(kept.map((event) => event.id))
    return events.filter((event) => {
        if (event.id === undefined) {
            return true
        } else if (seen.has(event.id)) {
            return false
        } else {
            seen.add(event.id)
            return true
        }
    })
}

// Inserts the events, and answers those it kept: all of them, unless
// another visitor's batch with the same IDs was kept since `notKept` looked
async function insertOnce(
    database: Database,
    rows: (typeof analytics_events.$inferInsert)[]
) {
    if (rows.length === 0) {
        return []
    }
    return await database
        .insert(analytics_events)
        .values(rows)
        .onConflictDoNothing({ target: analytics_events.id })
        .returning({
            id: analytics_events.id,
            visit_id: analytics_events.visit_id
        })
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
 *
 * One with a `visitor_id` says a person is there, so a visit of theirs
 * marked a robot's for its screen, or as one nobody saw, is judged again
 * (robots.ts), unless the event only brings a visitor
 * (`APP_ARRIVAL_EVENTS`, app.ts).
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
    for (const visitor_id of new Set(
        rows
            .filter((row) => !APP_ARRIVAL_EVENTS.includes(row.name))
            .flatMap((row) => row.visitor_id ?? [])
    )) {
        await judgeVisitsAgain(database, visitor_id)
    }
    return rows.length
}
