import { randomUUID } from "node:crypto"
import { asc, eq } from "drizzle-orm"
import { expect, test } from "vitest"
import { testApi } from "@/backend/tests/support/api"
import { analytics_events, analytics_visits } from "@/database/schema"
import { MINUTE, SECOND } from "@/utilities/primitives/durations"
import type { PageEvent } from "@/utilities/schemas/visits"

// A batch sent again, since its answer never came (record.ts): each event
// kept once, by its ID, through the whole API, as a page sends it

const CHROME =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

const VISITOR = "2f1c8e64-7b5a-4f2e-9c3d-8a6b1e0f4d27"
const COOKIE = `visitor=${VISITOR}`

type Api = Awaited<ReturnType<typeof testApi>>

function event(
    name: string,
    ago: number,
    path = "/",
    properties: PageEvent["properties"] = {}
): PageEvent {
    return { id: randomUUID(), name, at: Date.now() - ago, path, properties }
}

// Posts `events` as a page does, and answers the visitor its cookie then
// holds
async function send(api: Api, events: PageEvent[], cookie = COOKIE) {
    const response = await api.client.api.visits.$post(
        { json: { sent_at: Date.now(), events } },
        { headers: { cookie, "User-Agent": CHROME } }
    )
    expect(response.status).toBe(200)
    return /visitor=([^;]+)/.exec(response.headers.get("set-cookie") ?? "")?.[1]
}

async function kept({ database }: Api) {
    const visits = await database
        .select()
        .from(analytics_visits)
        .orderBy(asc(analytics_visits.started_at))
    const events = await database
        .select()
        .from(analytics_events)
        .orderBy(asc(analytics_events.occurred_at))
    return { visits, names: events.map((each) => each.name), events }
}

test("a batch sent twice, one after the other, is kept once", async () => {
    const api = await testApi({ visitor_mode: "remember" })
    const batch = [
        event("view", 10 * SECOND),
        event("leave", SECOND, "/", { visible_ms: 9000, active_ms: 9000 })
    ]
    await send(api, batch)
    await send(api, batch)
    const { visits, names, events } = await kept(api)
    expect(names).toEqual(["view", "leave"])
    expect(events.map((each) => each.id)).toEqual(batch.map(({ id }) => id))
    expect(visits).toHaveLength(1)
    expect(visits[0]).toMatchObject({ views: 1, bounced: true })
})

test("a batch sent twice at the same moment is kept once", async () => {
    const api = await testApi({ visitor_mode: "remember" })
    const batch = [event("view", 10 * SECOND), event("click", SECOND)]
    await Promise.all([send(api, batch), send(api, batch), send(api, batch)])
    const { visits, names } = await kept(api)
    expect(names).toEqual(["view", "click"])
    expect(visits).toHaveLength(1)
    expect(visits[0]).toMatchObject({ views: 1, clicks: 1 })
})

test("a batch sent again 40 minutes later starts no visit", async () => {
    const api = await testApi({ visitor_mode: "remember" })
    const batch = [event("view", 0)]
    await send(api, batch)
    // Its own time moves on by the clock the page sends with it
    const [view] = batch
    if (view === undefined) {
        throw new Error("The batch has no view")
    }
    await api.database
        .update(analytics_events)
        .set({ occurred_at: new Date(Date.now() - 40 * MINUTE) })
    await api.database.update(analytics_visits).set({
        started_at: new Date(Date.now() - 40 * MINUTE),
        ended_at: new Date(Date.now() - 40 * MINUTE)
    })
    await send(api, [{ ...view, at: Date.now() }])
    const { visits, names } = await kept(api)
    expect(names).toEqual(["view"])
    expect(visits).toHaveLength(1)
})

test("only what's new of a batch is kept, once each, and an event with no ID always is", async () => {
    const api = await testApi({ visitor_mode: "remember" })
    const view = event("view", 10 * SECOND)
    await send(api, [view])
    const click = event("click", 5 * SECOND)
    await send(api, [view, click, click])
    expect((await kept(api)).names).toEqual(["view", "click"])

    // A page opened before events had IDs
    const { id: _, ...old } = event("click", SECOND)
    await send(api, [old])
    await send(api, [old])
    expect((await kept(api)).names).toEqual(["view", "click", "click", "click"])
})

test("an ID sent in capitals is the same ID", async () => {
    const api = await testApi({ visitor_mode: "remember" })
    const view = event("view", SECOND)
    await send(api, [view])
    await send(api, [{ ...view, id: view.id?.toUpperCase() }])
    expect((await kept(api)).names).toEqual(["view"])
})

test("another visitor's event is never kept again under this one's, and leaves no visit", async () => {
    const api = await testApi({ visitor_mode: "remember" })
    const view = event("view", SECOND)
    await send(api, [view])
    await send(api, [view], "visitor=9d0c2c1e-55a1-4c1a-8f0e-0a7d5f1b2c3d")
    const { visits, events } = await kept(api)
    expect(events.map((each) => each.visitor_id)).toEqual([VISITOR])
    expect(visits).toHaveLength(1)
})

test("a batch two visitors send at the same moment is kept under one, and leaves the other no visit", async () => {
    const other = "9d0c2c1e-55a1-4c1a-8f0e-0a7d5f1b2c3d"
    for (let round = 0; round < 5; round += 1) {
        const api = await testApi({ visitor_mode: "remember" })
        const batch = [event("view", 5 * SECOND), event("click", SECOND)]
        await Promise.all([
            send(api, batch),
            send(api, batch, `visitor=${other}`)
        ])
        const { visits, names, events } = await kept(api)
        expect(names).toEqual(["view", "click"])
        expect(visits).toHaveLength(1)
        expect(visits[0]).toMatchObject({ views: 1, clicks: 1 })
        expect(new Set(events.map((each) => each.visitor_id))).toEqual(
            new Set([visits[0]?.visitor_id])
        )
    }
})

test("a first batch sent again before the browser had its cookie is one visitor, who keeps where they landed", async () => {
    for (const together of [true, false]) {
        const api = await testApi({ visitor_mode: "remember" })
        const view = event("view", 6 * SECOND, "/pricing", {
            utm_source: "newsletter"
        })
        const again = [view, event("leave", SECOND, "/pricing")]
        // Neither came with a cookie: the first one's answer never arrived
        let cookie: string | undefined
        if (together) {
            cookie = (
                await Promise.all([send(api, [view], ""), send(api, again, "")])
            )[1]
        } else {
            await send(api, [view], "")
            cookie = await send(api, again, "")
        }
        await send(api, [event("view", 0, "/about")], `visitor=${cookie}`)

        const { visits, names } = await kept(api)
        expect(names).toEqual(["view", "leave", "view"])
        expect(visits).toEqual([
            expect.objectContaining({
                visitor_id: cookie,
                landing_path: "/pricing",
                utm_source: "newsletter",
                views: 2
            })
        ])
    }
})

test("a first visit's one message sent twice, with no cookie yet, is one visitor and one visit", async () => {
    // A visit over before the first five seconds, whose view and leave go
    // together as the page hides: at once, one after the other, and several
    // at once
    for (const copies of [2, 2, 2, 5]) {
        for (const together of [true, false]) {
            const api = await testApi({ visitor_mode: "remember" })
            const batch = [
                event("view", 4 * SECOND),
                event("leave", SECOND, "/", {
                    visible_ms: 3000,
                    active_ms: 3000
                })
            ]
            const cookies: (string | undefined)[] = []
            if (together) {
                cookies.push(
                    ...(await Promise.all(
                        Array.from({ length: copies }, () =>
                            send(api, batch, "")
                        )
                    ))
                )
            } else {
                for (let copy = 0; copy < copies; copy += 1) {
                    cookies.push(await send(api, batch, ""))
                }
            }
            const { visits, names } = await kept(api)
            expect(names).toEqual(["view", "leave"])
            expect(visits).toEqual([
                expect.objectContaining({ views: 1, robot: false })
            ])
            // Whichever answer the browser hears, it's who it was kept as
            expect(new Set(cookies)).toEqual(new Set([visits[0]?.visitor_id]))
        }
    }
})

test("two people on one network, on the same phone at the same moment, stay two", async () => {
    const api = await testApi({ visitor_mode: "remember" })
    const at = Date.now() - 4 * SECOND
    const visit = () => [
        { ...event("view", 0), at },
        { ...event("leave", 0), at: at + 3 * SECOND }
    ]
    await Promise.all([send(api, visit(), ""), send(api, visit(), "")])
    const { visits, names } = await kept(api)
    expect(names).toHaveLength(4)
    expect(visits).toHaveLength(2)
    expect(new Set(visits.map((each) => each.visitor_id)).size).toBe(2)
})

test("two new browsers stay two visitors, and one with a cookie stays who it is", async () => {
    const api = await testApi({ visitor_mode: "remember" })
    const one = await send(api, [event("view", SECOND)], "")
    const other = await send(api, [event("view", SECOND)], "")
    expect(other).not.toBe(one)
    const [first] = (await kept(api)).events
    expect(
        await send(api, [
            { ...event("click", 0), id: first?.id },
            event("click", 0)
        ])
    ).toBe(VISITOR)
})

test("a first batch kept under the day's hash gives no visitor away once the site remembers them", async () => {
    const api = await testApi({ visitor_mode: "ask" })
    const view = event("view", SECOND)
    await send(api, [view], "")
    const [visit] = (await kept(api)).visits
    expect(visit?.anonymous).toBe(true)
    const cookie = await send(
        api,
        [view, event("click", 0)],
        "visitor_consent=given"
    )
    expect(cookie).not.toBe(visit?.visitor_id)
    const [click] = await api.database
        .select()
        .from(analytics_events)
        .where(eq(analytics_events.name, "click"))
    expect(click?.visitor_id).toBe(cookie)
})
