import { asc, sql } from "drizzle-orm"
import { expect, test } from "vitest"
import { analytics_visits } from "@/database/schema"
import { Storage } from "@/database/storage"
import { testDatabase } from "@/database/tests/support/database"
import { memoryStore } from "@/database/tests/support/storage"
import { MINUTE, SECOND } from "@/utilities/primitives/durations"
import type { PageEvent } from "@/utilities/schemas/visits"
import { findRobotVisits, workOutShortVisits } from "../jobs"
import { type PageVisit, recordVisit } from "../record"
import { BY_PEOPLE, byPeopleOrOpen } from "../robots"

// Which visits are a robot's (robots.ts): under a second, with nothing a
// person does, kept like anyone's and left out of what reports count, in a
// database of the test's own

const CHROME =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

type Context = Awaited<ReturnType<typeof setup>>

async function setup() {
    return {
        database: await testDatabase(),
        storage: new Storage(memoryStore().store),
        locate: () => null
    }
}

// A test's own moment, which every event in it counts back from
let clock: { test: string | undefined; now: number } | null = null

function testsNow() {
    const test = expect.getState().currentTestName
    if (clock === null || clock.test !== test) {
        clock = { test, now: Date.now() }
    }
    return clock.now
}

// A page's event, this long before the test's now
function event(
    name: string,
    ago: number,
    properties: PageEvent["properties"] = {}
): PageEvent {
    return { name, at: testsNow() - ago, path: "/", properties }
}

// A batch of one visitor's, each visitor's own by `visitor`
function batch(visitor: string, events: PageEvent[]): PageVisit {
    return {
        mode: "remember",
        visitor: {
            id: visitor,
            consent: "unasked",
            user_id: null,
            team_browser: false,
            ip: "203.0.113.9",
            user_agent: CHROME
        },
        sent_at: Date.now(),
        events
    }
}

let visitors = 0

// A visit of a new visitor's, made of `events`, and whether it's a robot's
async function visitOf(context: Context, events: PageEvent[]) {
    visitors += 1
    const visitor = `00000000-0000-4000-8000-${String(visitors).padStart(12, "0")}`
    await recordVisit(context, batch(visitor, events))
    return visitor
}

async function robotOf(context: Context, visitor: string) {
    const visits = await context.database
        .select({ robot: analytics_visits.robot })
        .from(analytics_visits)
        .where(sql`${analytics_visits.visitor_id} = ${visitor}`)
    expect(visits).toHaveLength(1)
    return visits[0]?.robot
}

test("a visit under a second with only what a page sends by itself is a robot's", async () => {
    const context = await setup()
    const only_a_view = await visitOf(context, [event("view", 0)])
    const with_an_error = await visitOf(context, [
        event("view", 380),
        event("error", 2, { kind: "error", message: "Script error" })
    ])
    const left_unseen = await visitOf(context, [
        event("view", 300),
        event("leave", 0, { visible_ms: 0, scroll: 0 })
    ])
    expect(await robotOf(context, only_a_view)).toBe(true)
    expect(await robotOf(context, with_an_error)).toBe(true)
    expect(await robotOf(context, left_unseen)).toBe(true)
})

test("a short visit with anything a person does is a person's", async () => {
    const context = await setup()
    const left_seen = await visitOf(context, [
        event("view", 400),
        event("leave", 0, { visible_ms: 380, scroll: 0 })
    ])
    const clicked = await visitOf(context, [
        event("view", 300),
        event("click", 0, { target: "book-a-call" })
    ])
    const raged = await visitOf(context, [
        event("view", 300),
        event("rage-click", 0, { clicks: 3 })
    ])
    const started_a_form = await visitOf(context, [
        event("view", 300),
        event("form-started", 0)
    ])
    expect(await robotOf(context, left_seen)).toBe(false)
    expect(await robotOf(context, clicked)).toBe(false)
    expect(await robotOf(context, raged)).toBe(false)
    expect(await robotOf(context, started_a_form)).toBe(false)
})

test("a visit of a second or more is a person's, whatever it did", async () => {
    const context = await setup()
    const lasted = await visitOf(context, [
        event("view", 3 * SECOND),
        event("view", 0)
    ])
    const just_a_second = await visitOf(context, [
        event("view", SECOND),
        event("error", 0, { kind: "error", message: "Script error" })
    ])
    expect(await robotOf(context, lasted)).toBe(false)
    expect(await robotOf(context, just_a_second)).toBe(false)
})

test("a visit still open reads as a robot's until its leave comes, then counts", async () => {
    const context = await setup()
    const visitor = await visitOf(context, [event("view", 2 * SECOND)])
    expect(await robotOf(context, visitor)).toBe(true)
    await recordVisit(
        context,
        batch(visitor, [
            event("leave", 2 * SECOND - 200, { visible_ms: 150, scroll: 0 })
        ])
    )
    expect(await robotOf(context, visitor)).toBe(false)
})

test("a report counts people, and one of now counts a visit still open too", async () => {
    const context = await setup()
    await visitOf(context, [event("view", 10 * MINUTE)])
    await visitOf(context, [event("view", 0)])
    await visitOf(context, [
        event("view", 10 * MINUTE),
        event("click", 10 * MINUTE - 100)
    ])
    const counted = async (where: ReturnType<typeof byPeopleOrOpen>) =>
        (await context.database.select().from(analytics_visits).where(where))
            .length
    expect(await counted(BY_PEOPLE)).toBe(1)
    expect(await counted(byPeopleOrOpen(new Date(testsNow() - MINUTE)))).toBe(2)
})

test("the job marks the robots' visits kept before the rule, and its dry run says how many", async () => {
    const context = await setup()
    const robot = await visitOf(context, [event("view", 0)])
    const person = await visitOf(context, [
        event("view", 300),
        event("click", 0)
    ])
    // As kept before robots were told apart
    await context.database.update(analytics_visits).set({ robot: false })
    const prepared = findRobotVisits.prepare({})
    if (!prepared.ok) {
        throw new Error("The job's input was refused")
    }
    expect(await prepared.data.plan(context.database)).toEqual({
        summary:
            "2 visits lasted under a second and would be worked out again, 0 of them marked a robot's already.",
        changes: 2
    })
    const first = await workOutShortVisits(context.database, null)
    expect(first.worked_out).toBe(2)
    expect(await workOutShortVisits(context.database, first.last_id)).toEqual({
        worked_out: 0,
        last_id: null
    })
    expect(await robotOf(context, robot)).toBe(true)
    expect(await robotOf(context, person)).toBe(false)
    const visits = await context.database
        .select({ robot: analytics_visits.robot })
        .from(analytics_visits)
        .orderBy(asc(analytics_visits.started_at))
    expect(visits).toHaveLength(2)
})
