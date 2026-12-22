import { sql } from "drizzle-orm"
import { expect, test, vi } from "vitest"
import { analytics_visits } from "@/database/schema"
import { Storage } from "@/database/storage"
import { testDatabase } from "@/database/tests/support/database"
import { memoryStore } from "@/database/tests/support/storage"
import type { PageEvent } from "@/utilities/schemas/visits"
import { recordEvents, recordVisit } from "../record"
import { judgeVisitsAgain } from "../summarize"

// What an app of its own says of its visits (app.ts), to the rules for a
// robot's screen and a page nobody saw (robots.ts): the events a page sends
// by itself, those that only bring a visitor, and what else makes one a
// real person's

vi.mock("../app", async (original) => ({
    ...(await original<typeof import("../app")>()),
    APP_UNPROMPTED_EVENTS: ["form-loaded"],
    APP_ARRIVAL_EVENTS: ["link-opened"],
    // Null for a visit with no source, which must read as not known
    APP_KNOWN_VISITS: [sql`analytics_visits.utm_source = 'customer'`]
}))

const VISITOR = "00000000-0000-4000-8000-000000000001"

async function visited(
    names: string[],
    landing: Record<string, string> = {},
    { path = "/", left = [] }: { path?: string; left?: PageEvent[] } = {}
) {
    const database = await testDatabase()
    const now = Date.now()
    await recordVisit(
        {
            database,
            storage: new Storage(memoryStore().store),
            locate: () => null
        },
        {
            mode: "remember",
            visitor: {
                id: VISITOR,
                consent: "unasked",
                user_id: null,
                team_browser: false,
                ip: "203.0.113.9",
                user_agent:
                    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
            },
            sent_at: now,
            events: [
                {
                    name: "view",
                    at: now - 5000,
                    path,
                    properties: { screen: "800x600", ...landing }
                },
                ...names.map((name) => ({
                    name,
                    at: now,
                    path: "/",
                    properties: {}
                })),
                ...left
            ]
        }
    )
    const robot = async () =>
        (
            await database
                .select({ robot: analytics_visits.robot })
                .from(analytics_visits)
        ).map((visit) => visit.robot)
    return { database, robot }
}

test("an event that only brings a visitor is no sign of a person, a page's or the server's", async () => {
    const { database, robot } = await visited(["link-opened"])
    expect(await robot()).toEqual([true])
    await recordEvents(database, [{ name: "link-opened", visitor_id: VISITOR }])
    await judgeVisitsAgain(database, VISITOR)
    expect(await robot()).toEqual([true])
    await recordEvents(database, [{ name: "booked", visitor_id: VISITOR }])
    expect(await robot()).toEqual([false])
})

test("a visit the app knows is a real person's isn't a robot's, once it does", async () => {
    const known = await visited(["click"], { utm_source: "customer" })
    // `utm_source` is worked out with the mark, so it's read the time after
    await judgeVisitsAgain(known.database, VISITOR)
    expect(await known.robot()).toEqual([false])
    const unknown = await visited(["click"])
    expect(await unknown.robot()).toEqual([true])
})

test("a page nobody saw is told whatever it sent by itself, unless the app knows better", async () => {
    // A form says it loaded before the script knows the page it's on, so
    // from `/`, whatever page it is
    const left_unseen = [
        {
            name: "leave",
            at: Date.now(),
            path: "/offer",
            properties: { visible_ms: 0 }
        }
    ]
    const unknown = await visited(
        ["form-loaded"],
        { screen: "1920x1080" },
        { path: "/offer", left: left_unseen }
    )
    expect(await unknown.robot()).toEqual([true])
    const known = await visited(
        ["form-loaded"],
        { screen: "1920x1080", utm_source: "customer" },
        { path: "/offer", left: left_unseen }
    )
    await judgeVisitsAgain(known.database, VISITOR)
    expect(await known.robot()).toEqual([false])
})
