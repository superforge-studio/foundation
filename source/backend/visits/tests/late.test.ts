import { randomUUID } from "node:crypto"
import { asc, eq } from "drizzle-orm"
import { expect, test } from "vitest"
import { analytics_events, analytics_visits, users } from "@/database/schema"
import { Storage } from "@/database/storage"
import { testDatabase } from "@/database/tests/support/database"
import { memoryStore } from "@/database/tests/support/storage"
import { DAY, HOUR, MINUTE, SECOND } from "@/utilities/primitives/durations"
import type { PageEvent } from "@/utilities/schemas/visits"
import {
    joinLateVisits,
    planLateVisits,
    removeRepeats,
    repairLateVisits
} from "../jobs"
import { EVENTS_A_VISIT, type PageVisit, recordVisit } from "../record"

// A tab closed long after its visit (late.ts): its `leave` joins the visit
// that opened the page and never starts one, and the job repairs the visits
// kept before it did, in a database of the test's own

const CHROME =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

const VISITOR = "2f1c8e64-7b5a-4f2e-9c3d-8a6b1e0f4d27"
const SOMEONE_ELSE = "9d0c2c1e-55a1-4c1a-8f0e-0a7d5f1b2c3d"

async function setup() {
    return {
        database: await testDatabase(),
        storage: new Storage(memoryStore().store),
        locate: () => null
    }
}

type Context = Awaited<ReturnType<typeof setup>>

// A test's own moment, which every event in it counts back from
let clock: { test: string | undefined; now: number } | null = null

function testsNow() {
    const test = expect.getState().currentTestName
    if (clock === null || clock.test !== test) {
        clock = { test, now: Date.now() }
    }
    return clock.now
}

function event(
    name: string,
    ago: number,
    path = "/",
    properties: PageEvent["properties"] = {}
): PageEvent {
    return { name, at: testsNow() - ago, path, properties }
}

// Keeps a batch of one visitor's, as their page sent it
async function send(
    context: Context,
    events: PageEvent[],
    visitor: Partial<PageVisit["visitor"]> = {},
    mode: PageVisit["mode"] = "remember"
) {
    return await recordVisit(context, {
        mode,
        visitor: {
            id: VISITOR,
            consent: "unasked",
            user_id: null,
            team_browser: false,
            ip: "203.0.113.9",
            user_agent: CHROME,
            ...visitor
        },
        sent_at: Date.now(),
        events
    })
}

// Each visit kept, oldest first, by where it landed, how long ago it
// started and ended, to the nearest second, and its events, each `late` or
// not
async function kept({ database }: Context) {
    const visits = await database
        .select()
        .from(analytics_visits)
        .orderBy(asc(analytics_visits.started_at))
    const events = await database
        .select()
        .from(analytics_events)
        .orderBy(asc(analytics_events.occurred_at), asc(analytics_events.name))
    const ago = (at: Date) =>
        Math.round((testsNow() - at.getTime()) / SECOND) * SECOND
    return visits.map((visit) => ({
        landed: visit.landing_path,
        from: ago(visit.started_at),
        to: ago(visit.ended_at),
        events: events
            .filter((each) => each.visit_id === visit.id)
            .map((each) =>
                JSON.stringify(each.properties).includes('"late":true')
                    ? `${each.name} late`
                    : each.name
            )
    }))
}

test("a tab closed 48 minutes later is the end of its visit, which ended when they stopped", async () => {
    const context = await setup()
    await send(context, [event("view", 50 * MINUTE, "/pricing")])
    const answer = await send(context, [
        event("leave", 2 * MINUTE, "/pricing", {
            visible_ms: 48 * MINUTE,
            active_ms: 20 * SECOND
        })
    ])
    expect(answer.kept).toBe(1)
    expect(await kept(context)).toEqual([
        {
            landed: "/pricing",
            from: 50 * MINUTE,
            to: 50 * MINUTE,
            events: ["view", "leave late"]
        }
    ])
    // What was read of it is kept as it was sent, and it's a person's
    const [leave] = await context.database
        .select()
        .from(analytics_events)
        .where(eq(analytics_events.name, "leave"))
    expect(leave?.properties).toEqual({
        visible_ms: 48 * MINUTE,
        active_ms: 20 * SECOND,
        late: true
    })
    const [visit] = await context.database.select().from(analytics_visits)
    expect(visit).toMatchObject({ robot: false, views: 1, bounced: true })
})

test("a tab nobody ever looked at, closed late, is no person's visit", async () => {
    const context = await setup()
    await send(context, [event("view", 50 * MINUTE)])
    await send(context, [event("leave", MINUTE, "/", { visible_ms: 0 })])
    const [visit] = await context.database.select().from(analytics_visits)
    expect(visit?.robot).toBe(true)
})

test("a leave within 30 minutes of the last event ends the visit, as ever", async () => {
    const context = await setup()
    await send(context, [event("view", 25 * MINUTE)])
    await send(context, [event("leave", 5 * MINUTE)])
    expect(await kept(context)).toEqual([
        {
            landed: "/",
            from: 25 * MINUTE,
            to: 5 * MINUTE,
            events: ["view", "leave"]
        }
    ])
})

test("a late leave with no view of its page in the week before is dropped, and starts nothing", async () => {
    const context = await setup()
    // No visit at all
    expect((await send(context, [event("leave", MINUTE)])).kept).toBe(0)
    // One that never viewed the page
    await send(context, [event("view", 2 * HOUR, "/pricing")])
    expect((await send(context, [event("leave", MINUTE)])).kept).toBe(0)
    // Someone else's view of it
    await send(context, [event("view", 2 * HOUR)], { id: SOMEONE_ELSE })
    expect((await send(context, [event("leave", MINUTE)])).kept).toBe(0)
    // One from more than a week before
    await context.database
        .update(analytics_events)
        .set({ occurred_at: new Date(testsNow() - 8 * DAY) })
    await context.database.update(analytics_visits).set({
        started_at: new Date(testsNow() - 8 * DAY),
        ended_at: new Date(testsNow() - 8 * DAY)
    })
    expect(
        (await send(context, [event("leave", MINUTE, "/pricing")])).kept
    ).toBe(0)

    expect((await kept(context)).map((visit) => visit.events)).toEqual([
        ["view"],
        ["view"]
    ])
})

test("a visit soon after a tab closed late is one of its own, with its own source", async () => {
    const context = await setup()
    await send(context, [
        event("view", 60 * MINUTE, "/", { utm_source: "google" })
    ])
    await send(context, [event("leave", 12 * MINUTE)])
    await send(context, [
        event("view", 2 * MINUTE, "/offer", { utm_source: "newsletter" })
    ])
    const visits = await context.database
        .select({ utm_source: analytics_visits.utm_source })
        .from(analytics_visits)
        .orderBy(asc(analytics_visits.started_at))
    expect(visits).toEqual([
        { utm_source: "google" },
        { utm_source: "newsletter" }
    ])
})

test("a page left after an hour for another ends the old visit, and the other starts one", async () => {
    const context = await setup()
    await send(context, [event("view", 65 * MINUTE, "/")])
    await send(context, [
        event("leave", 5 * MINUTE, "/"),
        event("view", 5 * MINUTE, "/pricing")
    ])
    expect(await kept(context)).toEqual([
        {
            landed: "/",
            from: 65 * MINUTE,
            to: 65 * MINUTE,
            events: ["view", "leave late"]
        },
        {
            landed: "/pricing",
            from: 5 * MINUTE,
            to: 5 * MINUTE,
            events: ["view"]
        }
    ])
})

test("a page viewed and closed late in one batch is one visit", async () => {
    const context = await setup()
    await send(context, [
        event("view", 60 * MINUTE),
        event("click", 59 * MINUTE),
        event("leave", MINUTE)
    ])
    expect(await kept(context)).toEqual([
        {
            landed: "/",
            from: 60 * MINUTE,
            to: 59 * MINUTE,
            events: ["view", "click", "leave late"]
        }
    ])
})

test("of two tabs on one page, a late leave joins the latest visit that viewed it", async () => {
    const context = await setup()
    await send(context, [event("view", 5 * HOUR)])
    await send(context, [event("view", 3 * HOUR)])
    await send(context, [event("leave", 2 * HOUR)])
    await send(context, [event("leave", HOUR)])
    expect((await kept(context)).map((visit) => visit.events)).toEqual([
        ["view"],
        ["view", "leave late", "leave late"]
    ])
})

test("an earlier visit's leave that arrives after a later visit joins its own, and isn't late if it wasn't", async () => {
    const context = await setup()
    await send(context, [event("view", 3 * HOUR, "/pricing")])
    await send(context, [event("view", MINUTE)])
    await send(context, [event("leave", 3 * HOUR - 10 * MINUTE, "/pricing")])
    expect(await kept(context)).toEqual([
        {
            landed: "/pricing",
            from: 3 * HOUR,
            to: 3 * HOUR - 10 * MINUTE,
            events: ["view", "leave"]
        },
        { landed: "/", from: MINUTE, to: MINUTE, events: ["view"] }
    ])
})

test("a visitor who isn't remembered, and one of the team's browsers, close late the same", async () => {
    const context = await setup()
    const unremembered = { id: null }
    await send(context, [event("view", HOUR)], unremembered, "never")
    await send(context, [event("leave", MINUTE)], unremembered, "never")
    const theirs = { team_browser: true }
    await send(context, [event("view", HOUR)], theirs)
    expect((await send(context, [event("leave", MINUTE)], theirs)).team).toBe(
        true
    )
    expect((await kept(context)).map((visit) => visit.events)).toEqual([
        ["view", "leave late"],
        ["view", "leave late"]
    ])
})

test("only the server says a leave is late, and the app's own `late` is its own", async () => {
    const context = await setup()
    await send(context, [
        event("view", 5 * MINUTE),
        event("delivery-chosen", 4 * MINUTE, "/", { late: true }),
        event("leave", 3 * MINUTE, "/", { late: true, scroll: 10 })
    ])
    const events = await context.database
        .select({ properties: analytics_events.properties })
        .from(analytics_events)
        .orderBy(asc(analytics_events.occurred_at))
    expect(events.map((each) => each.properties)).toEqual([
        {},
        { late: true },
        { scroll: 10 }
    ])
    const [visit] = await kept(context)
    expect(visit?.to).toBe(3 * MINUTE)
})

test("a full visit takes no more late leaves", async () => {
    const context = await setup()
    await send(context, [
        event("view", 2 * HOUR),
        ...Array.from({ length: EVENTS_A_VISIT - 1 }, () =>
            event("click", 2 * HOUR)
        )
    ])
    expect((await send(context, [event("leave", MINUTE)])).kept).toBe(0)
})

// A visit as one was kept before: one of `visitor`'s with `events`, whoever
// opened the page they're about, answering its ID
async function keepAsBefore(
    { database }: Context,
    events: PageEvent[],
    visitor_id = VISITOR
) {
    const id = randomUUID()
    const times = events.map((each) => each.at)
    await database.insert(analytics_visits).values({
        id,
        visitor_id,
        anonymous: false,
        started_at: new Date(Math.min(...times)),
        ended_at: new Date(Math.max(...times)),
        views: events.filter((each) => each.name === "view").length,
        clicks: events.filter((each) => each.name === "click").length
    })
    await database.insert(analytics_events).values(
        events.map(({ name, at, path, properties }) => ({
            source: "browser" as const,
            name,
            path,
            properties,
            visit_id: id,
            visitor_id,
            occurred_at: new Date(at)
        }))
    )
    return id
}

// Everything in both tables, to tell whether anything changed
async function everything({ database }: Context) {
    return {
        visits: await database
            .select()
            .from(analytics_visits)
            .orderBy(asc(analytics_visits.id)),
        events: await database
            .select()
            .from(analytics_events)
            .orderBy(asc(analytics_events.id))
    }
}

test("the job joins the visits a late tab made, deletes those no visit opened, and removes what was kept twice", async () => {
    const context = await setup()
    const { database } = context
    await keepAsBefore(context, [
        event("view", 5 * HOUR, "/pricing"),
        event("click", 5 * HOUR - MINUTE, "/pricing"),
        // Two of the same click can be real
        event("click", 5 * HOUR - MINUTE - SECOND, "/pricing")
    ])
    // The visit its tab made, closed late, sent twice
    const leave = { visible_ms: 60_000, active_ms: 9000 }
    await keepAsBefore(context, [
        event("leave", 4 * HOUR, "/pricing", leave),
        event("leave", 4 * HOUR - 20, "/pricing", leave)
    ])
    // One whose page no visit viewed
    await keepAsBefore(context, [event("leave", 3 * HOUR, "/gone")])
    // One with no page viewed, but something a person did
    await keepAsBefore(context, [
        event("click", 2 * HOUR, "/pricing"),
        event("leave", 2 * HOUR - MINUTE, "/pricing")
    ])
    // One whose events are gone, which nothing can be told of
    const emptied = await keepAsBefore(context, [event("leave", 9 * DAY)])
    await database
        .delete(analytics_events)
        .where(eq(analytics_events.visit_id, emptied))
    // Two leaves alike but further apart, or not quite alike
    await keepAsBefore(
        context,
        [
            event("view", HOUR),
            event("leave", 50 * MINUTE, "/", leave),
            event("leave", 50 * MINUTE - 3 * SECOND, "/", leave),
            event("leave", 50 * MINUTE - 4 * SECOND, "/", { visible_ms: 1 })
        ],
        SOMEONE_ELSE
    )

    // The dry run says so, and changes nothing
    const before = await everything(context)
    const prepared = repairLateVisits.prepare({})
    if (!prepared.ok) {
        throw new Error("The job's input was refused")
    }
    expect(await prepared.data.plan(database)).toEqual({
        summary:
            "Visits that were only a tab closed late: 1 would be joined to the visit that opened the page, and 1 deleted with their events, since no visit did. 0 more would be left alone, since another record names them. Repeated events that would be removed: 1.",
        changes: 3
    })
    expect(await everything(context)).toEqual(before)

    expect(await removeRepeats(database)).toEqual({ removed: 1 })
    expect(await joinLateVisits(database, null)).toMatchObject({
        found: 2,
        joined: 1,
        deleted: 1
    })
    const repaired = await kept(context)
    expect(repaired.map((visit) => visit.events)).toEqual([
        [],
        ["view", "click", "click", "leave late"],
        ["click", "leave"],
        ["view", "leave", "leave", "leave"]
    ])
    expect(repaired[1]?.to).toBe(5 * HOUR - MINUTE - SECOND)

    // Again, there's nothing left to do
    const after = await everything(context)
    expect(await planLateVisits(database)).toEqual({
        joined: 0,
        deleted: 0,
        left_alone: 0,
        repeats: 0
    })
    expect(await removeRepeats(database)).toEqual({ removed: 0 })
    expect(await joinLateVisits(database, null)).toMatchObject({ found: 0 })
    expect(await everything(context)).toEqual(after)
})

test("the job leaves a visit a row of the app's own names, and counts it", async () => {
    const context = await setup()
    const { database } = context
    await keepAsBefore(context, [event("view", 5 * HOUR)])
    const named = await keepAsBefore(context, [event("leave", 4 * HOUR)])
    await keepAsBefore(context, [event("leave", 2 * HOUR)])
    // Any column that holds an ID does: here a user's slug
    await database
        .insert(users)
        .values({ slug: named, email: "ada@example.com" })

    expect(await planLateVisits(database, [users.slug])).toEqual({
        joined: 1,
        deleted: 0,
        left_alone: 1,
        repeats: 0
    })
    await joinLateVisits(database, null, [users.slug])
    expect((await kept(context)).map((visit) => visit.events)).toEqual([
        ["view", "leave late"],
        ["leave"]
    ])
})
