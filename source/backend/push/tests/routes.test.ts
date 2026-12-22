import { beforeEach, describe, expect, test, vi } from "vitest"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { listenToLogs } from "@/backend/tests/support/logs"
import { push_keys, push_subscriptions } from "@/database/schema"
import { api_failure } from "@/utilities/schemas/failures"
import { keptPushes } from "./support/kept"

// Turning notifications on and off in a browser, and a test one, through
// the whole API: only a push service's address is taken, a browser is one
// person's at a time, and only its person turns it off or tests it

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
})

// A browser's subscription with a push service, as the browser hands it
// over: Google's unless it says
function browser(name: string, service = "https://fcm.googleapis.com") {
    return {
        endpoint: `${service}/fcm/send/${name}`,
        keys: {
            p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
            auth: "tBHItJI5svbpez7KI4CCXg"
        }
    }
}

type Api = Awaited<ReturnType<typeof testApi>>

// Turns notifications on in `subscription`'s browser, as whoever's
// logged in with `cookie`
function turnOn(
    api: Api,
    cookie: string,
    subscription: ReturnType<typeof browser>
) {
    return api.client.api.push.subscription.$put(
        { json: subscription },
        { headers: { cookie } }
    )
}

async function kept(api: Api) {
    return await api.database
        .select({
            endpoint: push_subscriptions.endpoint,
            user_id: push_subscriptions.user_id
        })
        .from(push_subscriptions)
}

async function reasonOf(response: Response) {
    return api_failure.parse(await response.json()).error.reason
}

describe("the server's public key", () => {
    test("is handed to whoever's logged in, the same each time", async () => {
        const api = await testApi()
        const { cookie } = await logInAs(api, "ada@example.com")

        const first = await api.client.api.push.key.$get(
            {},
            { headers: { cookie } }
        )
        const again = await api.client.api.push.key.$get(
            {},
            { headers: { cookie } }
        )

        expect(first.status).toBe(200)
        const [pair] = await api.database.select().from(push_keys)
        expect(await first.json()).toEqual({ public_key: pair?.public_key })
        expect(await again.json()).toEqual({ public_key: pair?.public_key })
    })

    test("needs someone logged in", async () => {
        const api = await testApi()

        const answer = await api.client.api.push.key.$get({})

        expect(answer.status).toBe(401)
    })
})

describe("turning them on", () => {
    test("keeps the browser, for whoever turned them on there last", async () => {
        const api = await testApi()
        const ada = await logInAs(api, "ada@example.com")
        const grace = await logInAs(api, "grace@example.com", "member")
        const laptop = browser("laptop")

        const on = await turnOn(api, ada.cookie, laptop)
        expect(on.status).toBe(200)
        expect(await kept(api)).toEqual([
            { endpoint: laptop.endpoint, user_id: ada.id }
        ])

        // Grace logs in on the same laptop and turns them on: it's hers
        await turnOn(api, grace.cookie, laptop)
        expect(await kept(api)).toEqual([
            { endpoint: laptop.endpoint, user_id: grace.id }
        ])
    })

    test("takes only a push service's address, over https", async () => {
        const api = await testApi()
        const { cookie } = await logInAs(api, "ada@example.com")

        for (const service of [
            "https://web.push.apple.com",
            "https://updates.push.services.mozilla.com",
            "https://wns2-par02p.notify.windows.com"
        ]) {
            const taken = await turnOn(api, cookie, browser("ok", service))
            expect(taken.status, service).toBe(200)
        }
        for (const service of [
            "https://example.com",
            "http://fcm.googleapis.com",
            "https://fcm.googleapis.com.example.com",
            "https://notfcm.googleapis.com"
        ]) {
            const refused = await turnOn(api, cookie, browser("no", service))
            expect(refused.status, service).toBe(400)
            expect(await reasonOf(refused)).toBe("invalid")
        }
        // Nor anything that isn't an address at all
        for (const endpoint of ["not an address", "https://fcm googleapis"]) {
            const refused = await turnOn(api, cookie, {
                ...browser("no"),
                endpoint
            })
            expect(refused.status, endpoint).toBe(400)
            expect(await reasonOf(refused)).toBe("invalid")
        }
        expect(await kept(api)).toHaveLength(3)
    })

    test("never reaches the logs, refused or not, as whoever has it can send to it", async () => {
        const api = await testApi()
        const { cookie } = await logInAs(api, "ada@example.com")
        const logs = listenToLogs()
        const laptop = browser("laptop-endpoint")
        const refused = browser("laptop-endpoint", "https://example.com")
        expect((await turnOn(api, cookie, refused)).status).toBe(400)
        const options = { headers: { cookie } }
        const json = { endpoint: laptop.endpoint }
        const tested = await api.client.api.push.test.$post({ json }, options)
        expect(tested.status).toBe(404)
        expect(logs.lines("A request was refused")).toHaveLength(2)
        for (const secret of [
            "laptop-endpoint",
            ...Object.values(laptop.keys)
        ]) {
            expect(logs.handed()).not.toContain(secret)
        }
    })

    test("takes only keys written as browsers write them", async () => {
        const api = await testApi()
        const { cookie } = await logInAs(api, "ada@example.com")
        const { endpoint, keys } = browser("laptop")

        for (const bad of [
            { ...keys, p256dh: "not base64!" },
            { ...keys, auth: "" },
            { ...keys, auth: "a".repeat(201) }
        ]) {
            const refused = await turnOn(api, cookie, { endpoint, keys: bad })
            expect(refused.status).toBe(400)
        }
        expect(await kept(api)).toEqual([])
    })

    test("is a browser's alone: no token turns them on", async () => {
        const api = await testApi()
        const { cookie } = await logInAs(api, "ada@example.com")
        const made = await api.client.api.account.tokens.$post(
            { json: { name: "Script", scopes: ["read", "act"] } },
            { headers: { cookie } }
        )
        if (made.status !== 200) {
            throw new Error("The test's token wasn't made")
        }
        const { token } = await made.json()

        const refused = await api.api.request(
            "http://localhost/api/push/subscription",
            {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify(browser("elsewhere"))
            }
        )

        expect(refused.status).toBe(403)
        expect(await reasonOf(refused)).toBe("browser-only")
        expect(await kept(api)).toEqual([])
    })
})

describe("turning them off", () => {
    test("forgets the browser, but only its own person's", async () => {
        const api = await testApi()
        const ada = await logInAs(api, "ada@example.com")
        const grace = await logInAs(api, "grace@example.com", "member")
        const laptop = browser("laptop")
        await turnOn(api, ada.cookie, laptop)
        const turnOff = (cookie: string) =>
            api.client.api.push.subscription.$delete(
                { json: { endpoint: laptop.endpoint } },
                { headers: { cookie } }
            )

        // Grace can't turn off Ada's
        expect((await turnOff(grace.cookie)).status).toBe(200)
        expect(await kept(api)).toHaveLength(1)

        expect((await turnOff(ada.cookie)).status).toBe(200)
        expect(await kept(api)).toEqual([])
        // And off again is still off
        expect((await turnOff(ada.cookie)).status).toBe(200)
    })
})

describe("logging out", () => {
    test("ends a browser's notifications with its session, however it's logged out", async () => {
        const api = await testApi()
        const laptop = await logInAs(api, "ada@example.com")
        const phone = await logInAs(api, "ada@example.com")
        const tablet = await logInAs(api, "ada@example.com")
        await turnOn(api, laptop.cookie, browser("laptop"))
        await turnOn(api, phone.cookie, browser("phone"))
        await turnOn(api, tablet.cookie, browser("tablet"))

        // The phone, logged out from the laptop's account page, gets no more
        const listed = await api.client.api.account.sessions.$get(
            {},
            { headers: { cookie: laptop.cookie } }
        )
        if (listed.status !== 200) {
            throw new Error("The sessions weren't listed")
        }
        const { sessions } = await listed.json()
        const phone_session = await sessionOf(api, phone.cookie, sessions)
        const ended = await api.client.api.account.sessions[":id"].$delete(
            { param: { id: phone_session } },
            { headers: { cookie: laptop.cookie } }
        )
        expect(ended.status).toBe(200)
        expect((await kept(api)).map((row) => row.endpoint).sort()).toEqual([
            browser("laptop").endpoint,
            browser("tablet").endpoint
        ])

        // Every other browser logged out, the tablet among them
        await api.client.api.account.sessions["logout-others"].$post(
            {},
            { headers: { cookie: laptop.cookie } }
        )
        expect(await kept(api)).toEqual([
            { endpoint: browser("laptop").endpoint, user_id: laptop.id }
        ])

        // And the laptop, logging out itself
        await api.client.api.auth.logout.$post(
            {},
            { headers: { cookie: laptop.cookie } }
        )
        expect(await kept(api)).toEqual([])
    })
})

// The id of the session a browser logged in with, among those listed, as
// the account page shows it to that browser
async function sessionOf(
    api: Api,
    cookie: string,
    listed: readonly { id: string }[]
) {
    const seen = await api.client.api.account.sessions.$get(
        {},
        { headers: { cookie } }
    )
    if (seen.status !== 200) {
        throw new Error("The sessions weren't listed")
    }
    const current = (await seen.json()).sessions.find(
        (session) => session.current
    )
    if (current === undefined || !listed.some(({ id }) => id === current.id)) {
        throw new Error("No session is this browser's")
    }
    return current.id
}

describe("a test notification", () => {
    test("goes to this browser alone, saying notifications are on", async () => {
        const api = await testApi()
        const { cookie } = await logInAs(api, "ada@example.com")
        await turnOn(api, cookie, browser("laptop"))
        await turnOn(api, cookie, browser("phone"))

        const tested = await api.client.api.push.test.$post(
            { json: { endpoint: browser("laptop").endpoint } },
            { headers: { cookie } }
        )

        expect(tested.status).toBe(200)
        expect(api.pushed).toEqual([
            {
                target: {
                    endpoint: browser("laptop").endpoint,
                    p256dh: browser("laptop").keys.p256dh,
                    auth: browser("laptop").keys.auth
                },
                message: expect.objectContaining({
                    title: "Notifications are on",
                    url: "/admin/account",
                    tag: "test"
                })
            }
        ])
    })

    test("is only for a browser of your own", async () => {
        const api = await testApi()
        const ada = await logInAs(api, "ada@example.com")
        const grace = await logInAs(api, "grace@example.com", "member")
        await turnOn(api, ada.cookie, browser("laptop"))

        const refused = await api.client.api.push.test.$post(
            { json: { endpoint: browser("laptop").endpoint } },
            { headers: { cookie: grace.cookie } }
        )

        expect(refused.status).toBe(404)
        expect(await reasonOf(refused)).toBe("not-found")
        expect(api.pushed).toEqual([])
    })

    test("forgets a browser its push service says is gone", async () => {
        const laptop = browser("laptop")
        const pushes = keptPushes({ gone: [laptop.endpoint] })
        const api = await testApi({ push: pushes.send })
        const { cookie } = await logInAs(api, "ada@example.com")
        await turnOn(api, cookie, laptop)

        const tested = await api.client.api.push.test.$post(
            { json: { endpoint: laptop.endpoint } },
            { headers: { cookie } }
        )

        expect(tested.status).toBe(410)
        expect(await reasonOf(tested)).toBe("gone")
        expect(await kept(api)).toEqual([])
    })

    test("says so when the push service doesn't take it", async () => {
        const laptop = browser("laptop")
        const pushes = keptPushes({ failing: [laptop.endpoint] })
        const api = await testApi({ push: pushes.send })
        const { cookie } = await logInAs(api, "ada@example.com")
        await turnOn(api, cookie, laptop)

        const tested = await api.client.api.push.test.$post(
            { json: { endpoint: laptop.endpoint } },
            { headers: { cookie } }
        )

        expect(tested.status).toBe(502)
        expect(await reasonOf(tested)).toBe("failed")
        expect(await kept(api)).toHaveLength(1)
    })
})
