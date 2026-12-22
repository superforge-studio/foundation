import { sql } from "drizzle-orm"
import { expect, test } from "vitest"
import { analytics_events, analytics_visits, users } from "@/database/schema"
import { Storage } from "@/database/storage"
import { testDatabase } from "@/database/tests/support/database"
import { memoryStore } from "@/database/tests/support/storage"
import { MINUTE, SECOND } from "@/utilities/primitives/durations"
import type { PageEvent } from "@/utilities/schemas/visits"
import { findRobotVisits, markRobotVisits } from "../jobs"
import { type PageVisit, recordEvents, recordVisit } from "../record"
import { BY_PEOPLE, byPeopleOrOpen } from "../robots"

// Which visits are a robot's (robots.ts): under a second, with nothing a
// person does, on a screen only a robot has, or of pages nobody ever saw,
// kept like anyone's and left out of what reports count, in a database of
// the test's own

const CHROME =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
const ANDROID =
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
const IPAD =
    "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"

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
    properties: PageEvent["properties"] = {},
    path = "/"
): PageEvent {
    return { name, at: testsNow() - ago, path, properties }
}

// A batch of one visitor's, each visitor's own by `visitor`
function batch(
    visitor: string,
    events: PageEvent[],
    who: Partial<PageVisit["visitor"]> = {}
): PageVisit {
    return {
        mode: "remember",
        visitor: {
            id: visitor,
            consent: "unasked",
            user_id: null,
            team_browser: false,
            ip: "203.0.113.9",
            user_agent: CHROME,
            ...who
        },
        sent_at: Date.now(),
        events
    }
}

let visitors = 0

// A visit of a new visitor's, made of `events`, and whether it's a robot's
async function visitOf(
    context: Context,
    events: PageEvent[],
    who: Partial<PageVisit["visitor"]> = {}
) {
    visitors += 1
    const visitor = `00000000-0000-4000-8000-${String(visitors).padStart(12, "0")}`
    await recordVisit(context, batch(visitor, events, who))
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

// Eight seconds on a page, seen and clicked once, on `screen`
function read(screen: string | null): PageEvent[] {
    return [
        event("view", 8 * SECOND, screen === null ? {} : { screen }),
        event("click", 5 * SECOND, { target: "a" }),
        event("leave", 0, { visible_ms: 8 * SECOND, scroll: 40 })
    ]
}

test("a visit on a screen of exactly 800x600 is a robot's, however long and clicked", async () => {
    const context = await setup()
    expect(
        await robotOf(context, await visitOf(context, read("800x600")))
    ).toBe(true)
    for (const screen of [
        "600x800",
        "800x601",
        "1800x600",
        "1920x1080",
        "nothing",
        null
    ]) {
        const visitor = await visitOf(context, read(screen))
        expect(await robotOf(context, visitor), String(screen)).toBe(false)
    }
})

test("an iPhone on a screen no iPhone has is a robot's, either way up", async () => {
    const context = await setup()
    for (const screen of ["1920x1080", "1080x1920", "1000x1000"]) {
        const visitor = await visitOf(context, read(screen), {
            user_agent: IPHONE
        })
        expect(await robotOf(context, visitor), screen).toBe(true)
    }
})

test("a real phone's visit is a person's, held any way, folded, zoomed or on a monitor", async () => {
    const context = await setup()
    const phones: [string, string[]][] = [
        [
            IPHONE,
            [
                // The smallest, a zoomed display, the largest, and on its side
                "320x568",
                "375x812",
                "440x956",
                "956x440",
                // One that unfolds, both ways
                "626x890",
                "951x669",
                // Just under, and a screen that can't be read
                "999x2000",
                "1920",
                "99999999999x99999999999"
            ]
        ],
        [
            ANDROID,
            [
                "360x800",
                "915x412",
                // Unfolded
                "884x1104",
                // Plugged into a monitor, and an old app's real pixels
                "1920x1080",
                "2560x1440",
                "1080x2400"
            ]
        ],
        // A tablet, and a computer, which may be any size
        [IPAD, ["1032x1376"]],
        [CHROME, ["1920x1080"]]
    ]
    for (const [user_agent, screens] of phones) {
        for (const screen of screens) {
            const visitor = await visitOf(context, read(screen), { user_agent })
            expect(await robotOf(context, visitor), screen).toBe(false)
        }
    }
})

test("a browser moved to another screen isn't a robot's for one of them", async () => {
    const context = await setup()
    const moved = await visitOf(context, [
        event("view", 9 * SECOND, { screen: "800x600" }),
        event("view", 5 * SECOND, { screen: "1920x1080" }),
        event("leave", 0, { visible_ms: 5 * SECOND })
    ])
    expect(await robotOf(context, moved)).toBe(false)
})

test("a robot's screen is a person's once a form is started, and stays so", async () => {
    const context = await setup()
    const visitor = await visitOf(context, read("800x600"))
    expect(await robotOf(context, visitor)).toBe(true)
    await recordVisit(context, batch(visitor, [event("form-started", 0)]))
    expect(await robotOf(context, visitor)).toBe(false)
    await recordVisit(
        context,
        batch(visitor, [event("leave", 0, { visible_ms: 10 })])
    )
    expect(await robotOf(context, visitor)).toBe(false)
})

test("a robot's screen is a person's once they log in, remembered or not", async () => {
    const context = await setup()
    const [user] = await context.database
        .insert(users)
        .values({
            slug: "ada",
            email: "ada@example.com"
        })
        .returning({ id: users.id })
    if (user === undefined) {
        throw new Error("The user wasn't made")
    }
    const visitor = await visitOf(context, read("800x600"))
    expect(await robotOf(context, visitor)).toBe(true)
    await recordVisit(
        context,
        batch(visitor, [event("view", 0)], { user_id: user.id })
    )
    expect(await robotOf(context, visitor)).toBe(false)

    // One the site doesn't remember: only the browser's cookie says so
    await recordVisit(context, {
        ...batch(visitor, read("800x600"), { team_browser: true }),
        mode: "never"
    })
    const marked = await context.database
        .select({ robot: analytics_visits.robot })
        .from(analytics_visits)
        .where(sql`${analytics_visits.anonymous}`)
    expect(marked).toEqual([{ robot: false }])
})

test("a robot's screen is a person's once the server says something happened there", async () => {
    const context = await setup()
    const visitor = await visitOf(context, read("800x600"))
    const other = await visitOf(context, read("800x600"))
    // Long after, and nobody's, which say nothing of the visit
    await recordEvents(context.database, [
        {
            name: "form-submitted",
            visitor_id: visitor,
            at: new Date(testsNow() + 40 * MINUTE)
        },
        { name: "form-submitted" }
    ])
    expect(await robotOf(context, visitor)).toBe(true)
    // In a transaction of the caller's, as a form's is
    await context.database.transaction(async (transaction) => {
        await recordEvents(transaction, [
            { name: "form-submitted", visitor_id: visitor }
        ])
    })
    expect(await robotOf(context, visitor)).toBe(false)
    expect(await robotOf(context, other)).toBe(true)
})

test("a form and a page's batch at once don't wait for each other", async () => {
    const context = await setup()
    // As a table of an app's own, whose rows name a visit
    await context.database.execute(
        sql`create table leads (visit_id uuid references analytics_visits (id))`
    )
    const visitor = await visitOf(context, read("800x600"))
    const [visit] = await context.database
        .select({ id: analytics_visits.id })
        .from(analytics_visits)
    for (let turn = 0; turn < 5; turn++) {
        await Promise.all([
            context.database.transaction(async (transaction) => {
                await transaction.execute(
                    sql`insert into leads values (${visit?.id})`
                )
                await recordEvents(transaction, [
                    { name: "form-submitted", visitor_id: visitor }
                ])
            }),
            recordVisit(context, batch(visitor, [event("click", 0)]))
        ])
    }
    expect(await robotOf(context, visitor)).toBe(false)
})

// Eight seconds on a page that was never on screen, scrolled and clicked
// all the same
function unseen(): PageEvent[] {
    return [
        event("view", 8 * SECOND, { screen: "1920x1080" }),
        event("click", 5 * SECOND, { target: "a" }),
        event("leave", 0, { visible_ms: 0, scroll: 100 })
    ]
}

test("a visit whose pages were left without ever being on screen is a robot's, whatever it did", async () => {
    const context = await setup()
    const clicked = await visitOf(context, unseen())
    const two_pages = await visitOf(context, [
        event("view", 9 * SECOND),
        event("leave", 5 * SECOND, { visible_ms: 0 }),
        event("view", 5 * SECOND, {}, "/pricing"),
        event("leave", 0, { visible_ms: 0 }, "/pricing")
    ])
    expect(await robotOf(context, clicked)).toBe(true)
    expect(await robotOf(context, two_pages)).toBe(true)

    // Closed hours after, which the server marks `late`
    const closed_late = await visitOf(context, [
        event("view", 3 * 60 * MINUTE),
        event("click", 3 * 60 * MINUTE - 5 * SECOND)
    ])
    expect(await robotOf(context, closed_late)).toBe(false)
    await recordVisit(
        context,
        batch(closed_late, [event("leave", 0, { visible_ms: 0 })])
    )
    expect(await robotOf(context, closed_late)).toBe(true)
})

test("a tab opened behind another counts once someone looks at it", async () => {
    const context = await setup()
    const looked_at = await visitOf(context, [
        event("view", 10 * MINUTE),
        event("leave", 0, { visible_ms: 4 * SECOND })
    ])
    expect(await robotOf(context, looked_at)).toBe(false)
    // Left unseen, then come back to
    const visitor = await visitOf(context, [
        event("view", 10 * MINUTE),
        event("leave", 5 * MINUTE, { visible_ms: 0 })
    ])
    expect(await robotOf(context, visitor)).toBe(true)
    await recordVisit(
        context,
        batch(visitor, [event("leave", 0, { visible_ms: 4 * SECOND })])
    )
    expect(await robotOf(context, visitor)).toBe(false)
})

test("a tab closed unseen behind the one someone's on leaves their visit a person's", async () => {
    const context = await setup()
    const visitor = await visitOf(context, [
        event("view", MINUTE),
        event("view", 40 * SECOND, {}, "/pricing"),
        event("leave", 30 * SECOND, { visible_ms: 0 }, "/pricing")
    ])
    expect(await robotOf(context, visitor)).toBe(false)
    await recordVisit(
        context,
        batch(visitor, [event("leave", 0, { visible_ms: MINUTE })])
    )
    expect(await robotOf(context, visitor)).toBe(false)
})

test("the same page open twice, one closed unseen, leaves the visit a person's", async () => {
    const context = await setup()
    // One read and clicked on, the other opened behind it and closed. The
    // one they read may never say it was left, or say so in a later visit
    const visitor = await visitOf(context, [
        event("view", 5 * MINUTE),
        event("view", 4 * MINUTE),
        event("leave", 3 * MINUTE, { visible_ms: 0 }),
        event("click", 30 * SECOND)
    ])
    expect(await robotOf(context, visitor)).toBe(false)
    // Closed unseen as well, so nobody saw either
    await recordVisit(
        context,
        batch(visitor, [event("leave", 0, { visible_ms: 0 })])
    )
    expect(await robotOf(context, visitor)).toBe(true)
})

test("a page not left yet, viewed or only clicked on, may be one someone sees", async () => {
    const context = await setup()
    // Sent on to another page at once, in the same millisecond
    const sent_on = await visitOf(context, [
        event("view", 20 * SECOND),
        event("leave", 20 * SECOND, { visible_ms: 0 }),
        event("view", 20 * SECOND, {}, "/pricing"),
        event("click", 5 * SECOND, {}, "/pricing")
    ])
    expect(await robotOf(context, sent_on)).toBe(false)
    // A page viewed in the visit before and read since, clicked on in this
    // one, with a tab opened behind it and closed unseen
    const read_long = await visitOf(context, [
        event("view", 50 * MINUTE, {}, "/guide"),
        event("click", 10 * MINUTE, {}, "/guide"),
        event("view", 9 * MINUTE),
        event("leave", 8 * MINUTE, { visible_ms: 0 })
    ])
    const marks = await context.database
        .select({ robot: analytics_visits.robot })
        .from(analytics_visits)
        .where(
            sql`${analytics_visits.visitor_id} = ${read_long} and ${analytics_visits.clicks} = 1`
        )
    expect(marks).toEqual([{ robot: false }])
})

test("a leave that doesn't say how long its page was on screen says nothing", async () => {
    const context = await setup()
    const says: PageEvent["properties"][] = [
        {},
        { visible_ms: null },
        { visible_ms: "0" },
        { visible_ms: false },
        // On screen while the computer's clock was set back
        { visible_ms: -1500 }
    ]
    for (const properties of says) {
        const visitor = await visitOf(context, [
            event("view", 8 * SECOND),
            event("leave", 0, properties)
        ])
        expect(
            await robotOf(context, visitor),
            JSON.stringify(properties)
        ).toBe(false)
    }
    // Nor does another page's that says it wasn't
    const one_of_two = await visitOf(context, [
        event("view", 9 * SECOND),
        event("leave", 5 * SECOND),
        event("view", 5 * SECOND, {}, "/pricing"),
        event("leave", 0, { visible_ms: 0 }, "/pricing")
    ])
    expect(await robotOf(context, one_of_two)).toBe(false)
})

test("a visit nobody saw is a person's with any sign of one, on it or later", async () => {
    const context = await setup()
    const [user] = await context.database
        .insert(users)
        .values({ slug: "ada", email: "ada@example.com" })
        .returning({ id: users.id })
    if (user === undefined) {
        throw new Error("The user wasn't made")
    }
    const started_a_form = await visitOf(context, [
        ...unseen(),
        event("form-started", 1)
    ])
    const logged_in = await visitOf(context, unseen(), { user_id: user.id })
    const teams = await visitOf(context, unseen(), { team_browser: true })
    expect(await robotOf(context, started_a_form)).toBe(false)
    expect(await robotOf(context, logged_in)).toBe(false)
    expect(await robotOf(context, teams)).toBe(false)

    // The server says something happened in its browser
    const sent_a_form = await visitOf(context, unseen())
    const other = await visitOf(context, unseen())
    expect(await robotOf(context, sent_a_form)).toBe(true)
    await recordEvents(context.database, [
        { name: "form-submitted", visitor_id: sent_a_form }
    ])
    expect(await robotOf(context, sent_a_form)).toBe(false)
    expect(await robotOf(context, other)).toBe(true)

    // One of the team logs in on it
    const logs_in = await visitOf(context, unseen())
    expect(await robotOf(context, logs_in)).toBe(true)
    await recordVisit(
        context,
        batch(logs_in, [event("view", 0)], { user_id: user.id })
    )
    expect(await robotOf(context, logs_in)).toBe(false)
})

test("the job leaves alone a visit with some of its events gone", async () => {
    const context = await setup()
    const visitor = await visitOf(context, [
        event("view", 9 * SECOND, { screen: "1920x1080" }),
        event("click", 5 * SECOND),
        event("view", 0)
    ])
    const all = () => context.database.select().from(analytics_visits)
    const before = await all()
    await context.database
        .delete(analytics_events)
        .where(
            sql`${analytics_events.occurred_at} < now() - interval '3 seconds'`
        )
    expect(await markRobotVisits(context.database, null)).toMatchObject({
        marked: 0,
        unmarked: 0
    })
    expect(await all()).toEqual(before)
    expect(await robotOf(context, visitor)).toBe(false)
})

test("a batch and a server's event at once leave a person's visit unmarked", async () => {
    const context = await setup()
    for (let turn = 0; turn < 5; turn++) {
        const visitor = await visitOf(context, read("800x600"))
        await Promise.all([
            recordEvents(context.database, [
                { name: "form-submitted", visitor_id: visitor }
            ]),
            recordVisit(context, batch(visitor, [event("click", 0)]))
        ])
        expect(await robotOf(context, visitor)).toBe(false)
    }
})

test("today's rule stays: a server's event doesn't make a visit gone at once a person's", async () => {
    const context = await setup()
    const visitor = await visitOf(context, [event("view", 0)])
    await recordEvents(context.database, [
        { name: "form-submitted", visitor_id: visitor }
    ])
    expect(await robotOf(context, visitor)).toBe(true)
})

test("the job marks and unmarks what the rule would, and its dry run counts only those", async () => {
    const context = await setup()
    const robot = await visitOf(context, [event("view", 0)])
    const person = await visitOf(context, [
        event("view", 300),
        event("click", 0)
    ])
    const small = await visitOf(context, read("800x600"))
    const iphone = await visitOf(context, read("1920x1080"), {
        user_agent: IPHONE
    })
    const started_a_form = await visitOf(context, [
        ...read("800x600"),
        event("form-started", 1)
    ])
    const never_seen = await visitOf(context, unseen())
    const pruned = await visitOf(context, read("800x600"))
    // As kept before the rule was what it is, with one marked that isn't a
    // robot's, and one whose events are gone
    await context.database.update(analytics_visits).set({ robot: false })
    await context.database
        .update(analytics_visits)
        .set({ robot: true })
        .where(sql`${analytics_visits.visitor_id} = ${person}`)
    await context.database
        .delete(analytics_events)
        .where(sql`${analytics_events.visitor_id} = ${pruned}`)

    const prepared = findRobotVisits.prepare({})
    if (!prepared.ok) {
        throw new Error("The job's input was refused")
    }
    expect(await prepared.data.plan(context.database)).toEqual({
        summary:
            "Visits that would be newly marked a robot's, and left out of reports: 4. Visits marked now that would be unmarked, and counted again: 1. None would be deleted.",
        changes: 5
    })
    // Which changed nothing
    expect(await robotOf(context, small)).toBe(false)

    const first = await markRobotVisits(context.database, null)
    expect(first).toMatchObject({ checked: 7, marked: 4, unmarked: 1 })
    expect(await markRobotVisits(context.database, first.last_id)).toEqual({
        checked: 0,
        marked: 0,
        unmarked: 0,
        last_id: null
    })
    expect(await robotOf(context, robot)).toBe(true)
    expect(await robotOf(context, small)).toBe(true)
    expect(await robotOf(context, iphone)).toBe(true)
    expect(await robotOf(context, never_seen)).toBe(true)
    expect(await robotOf(context, person)).toBe(false)
    expect(await robotOf(context, started_a_form)).toBe(false)
    expect(await robotOf(context, pruned)).toBe(false)
    expect((await prepared.data.plan(context.database)).changes).toBe(0)
})
