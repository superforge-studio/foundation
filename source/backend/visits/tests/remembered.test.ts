import { expect, test } from "vitest"
import { testApi } from "@/backend/tests/support/api"
import { analytics_events, analytics_visits } from "@/database/schema"
import type { VisitorMode } from "@/utilities/visitors"
import type { Locate } from "../location"

// Whether the site remembers a browser, through the whole API, in each of
// the site's modes: what a third party's script that only runs for a
// remembered visitor, like Meta's pixel, asks before it loads. It agrees
// with what a batch decides, and keeps and sets nothing itself.

const KEPT_ID = "2f1c8e64-7b5a-4f2e-9c3d-8a6b1e0f4d27"

const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"

const GOOGLEBOT =
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"

// The API in `mode`, with visitors placed by `locate`: nowhere, unless the
// test says
async function setup(visitor_mode: VisitorMode, locate?: Locate) {
    return await testApi({ visitor_mode, locate })
}

// Asks as a page does, from a phone, with `cookie` and any other `headers`
async function ask(
    api: Awaited<ReturnType<typeof testApi>>,
    cookie = "",
    headers: Record<string, string> = {}
) {
    const response = await api.client.api.visits.remembered.$get(
        {},
        { headers: { cookie, "User-Agent": IPHONE, ...headers } }
    )
    expect(response.status).toBe(200)
    // Never a cookie, whatever it answers
    expect(response.headers.getSetCookie()).toEqual([])
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    return await response.json()
}

test("in remember mode, everyone is remembered but whoever declined", async () => {
    const api = await setup("remember")
    expect(await ask(api)).toEqual({ remembered: true })
    expect(await ask(api, `visitor=${KEPT_ID}`)).toEqual({ remembered: true })
    expect(await ask(api, "visitor_consent=declined")).toEqual({
        remembered: false
    })
})

test("in ask mode, only whoever accepted is remembered", async () => {
    const api = await setup("ask")
    expect(await ask(api)).toEqual({ remembered: false })
    // An ID kept before they were asked isn't consent
    expect(await ask(api, `visitor=${KEPT_ID}`)).toEqual({ remembered: false })
    expect(await ask(api, "visitor_consent=declined")).toEqual({
        remembered: false
    })
    expect(await ask(api, "visitor_consent=given")).toEqual({
        remembered: true
    })
})

test("in ask-in-eu mode, a visitor where GDPR applies, or who can't be placed, is remembered only once they accept", async () => {
    const places: Record<string, string> = {
        "198.51.100.7": "DE",
        "203.0.113.9": "US"
    }
    const api = await setup("ask-in-eu", (ip) => {
        const country = places[ip]
        return country === undefined
            ? null
            : { country, region: null, city: null }
    })
    const german = { "X-Real-IP": "198.51.100.7" }
    const american = { "X-Real-IP": "203.0.113.9" }

    expect(await ask(api, "", german)).toEqual({ remembered: false })
    expect(await ask(api, "visitor_consent=given", german)).toEqual({
        remembered: true
    })
    expect(await ask(api, "", american)).toEqual({ remembered: true })
    // Nowhere the server can place, as everyone on this computer is
    expect(await ask(api)).toEqual({ remembered: false })
})

test("in never mode, no one is remembered, whatever they answered", async () => {
    const api = await setup("never")
    expect(await ask(api)).toEqual({ remembered: false })
    expect(await ask(api, `visitor=${KEPT_ID}; visitor_consent=given`)).toEqual(
        { remembered: false }
    )
})

test("a bot is never remembered", async () => {
    const api = await setup("remember")
    expect(await ask(api, "", { "User-Agent": GOOGLEBOT })).toEqual({
        remembered: false
    })
})

test("asking keeps nothing: no visit, and no event", async () => {
    const api = await setup("remember")
    await ask(api)
    await ask(api, `visitor=${KEPT_ID}`)
    expect(await api.database.select().from(analytics_visits)).toEqual([])
    expect(await api.database.select().from(analytics_events)).toEqual([])
})
