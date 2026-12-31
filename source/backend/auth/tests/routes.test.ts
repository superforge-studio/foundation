import { eq } from "drizzle-orm"
import { Hono } from "hono"
import { expect, onTestFinished, test, vi } from "vitest"
import { withVariables } from "@/backend"
import type { Access } from "@/backend/auth/access"
import { ACCESS } from "@/backend/auth/app"
import type { ApiEnvironment } from "@/backend/context"
import type { Infra } from "@/backend/infra"
import { standInInfra } from "@/backend/infra"
import { testApi } from "@/backend/tests/support/api"
import { listenToLogs } from "@/backend/tests/support/logs"
import type { Database } from "@/database"
import { sessions, users } from "@/database/schema"
import { fromNow } from "@/database/time"
import { DAY } from "@/utilities/primitives/durations"
import { ownPath } from "@/utilities/schemas/auth"
import { api_failure } from "@/utilities/schemas/failures"
import { loggedIn } from "../logged-in"
import { sha256 } from "../tokens"

// Logging in through the whole API, with Infra's stand-in, which answers
// the code and the link as a test key's logins do: from the email to a
// session, by the code and by the link, and out again

const EMAIL = "ada@example.com"

// The team here: Ada, who logs in, with this app's roles
const ADA = {
    slug: "ada",
    first_name: "Ada",
    last_name: "Lovelace",
    email: "Ada@Example.com",
    role: "owner" as const
}
const TEAM: Access = { team: [ADA], roles: ACCESS.roles }

// The whole API with Ada on the team, and anything in `replacing`
function teamApi(replacing: Parameters<typeof testApi>[0] = {}) {
    return testApi({ access: TEAM, ...replacing })
}

// The `session` cookie a response set, as a request sends it back
function sessionCookie(response: Response) {
    const set = response.headers.get("Set-Cookie") ?? ""
    const match = /(?:^|,\s*)session=([^;]*)/.exec(set)
    return match?.[1] === undefined ? null : `session=${match[1]}`
}

// Starts a login for `email`, and answers its code and link's token
async function emailed(
    client: Awaited<ReturnType<typeof testApi>>["client"],
    email = EMAIL
) {
    const response = await client.api.auth.start.$post({ json: { email } })
    expect(response.status).toBe(200)
    if (response.status !== 200) {
        throw new Error("The login didn't start")
    }
    const { development } = await response.json()
    if (development === null || development.link === null) {
        throw new Error("A dev server's login answers its code and link")
    }
    const [, token = ""] = development.link.split("#")
    return { code: development.code, token }
}

test("logs in with the emailed code, making the user, and the session says who", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { client, database } = await teamApi()
    const { code } = await emailed(client)

    const verified = await client.api.auth.verify.$post({
        json: { email: EMAIL, code }
    })
    expect(verified.status).toBe(200)
    const cookie = sessionCookie(verified)
    expect(cookie).not.toBeNull()

    const session = await client.api.auth.session.$get(
        {},
        { headers: { cookie: cookie ?? "" } }
    )

    if (session.status !== 200) {
        throw new Error("No session answered")
    }
    const { user } = await session.json()
    expect(user?.email).toBe(EMAIL)

    const [row] = await database.select().from(users)
    expect(row?.logged_in_at).not.toBeNull()
})

test("the session's cookie is kept from scripts and other sites", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { client } = await teamApi()
    const { code } = await emailed(client)
    const verified = await client.api.auth.verify.$post({
        json: { email: EMAIL, code }
    })
    const set = verified.headers.get("Set-Cookie") ?? ""
    expect(set).toMatch(/HttpOnly/)
    expect(set).toMatch(/SameSite=Lax/)
    expect(set).toMatch(/Path=\//)
    expect(set).toMatch(/Max-Age=2592000/)
})

test("a build never answers the code, whatever Infra says", async () => {
    vi.stubEnv("DEV", false)
    onTestFinished(() => {
        vi.unstubAllEnvs()
    })
    const { client } = await teamApi()
    const response = await client.api.auth.start.$post({
        json: { email: EMAIL }
    })
    expect(response.status).toBe(200)
    if (response.status === 200) {
        expect((await response.json()).development).toBeNull()
    }
})

test("logs in with the email's link", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { client } = await teamApi()
    const { token } = await emailed(client)
    const verified = await client.api.auth.verify.$post({ json: { token } })
    expect(verified.status).toBe(200)
    if (verified.status === 200) {
        expect(await verified.json()).toMatchObject({
            user: { email: EMAIL }
        })
    }
})

test("the email's link opens this app's /login, and the answer names the address it went to", async () => {
    const { client } = await teamApi()
    const response = await client.api.auth.start.$post({
        json: { email: EMAIL }
    })
    expect(response.status).toBe(200)
    if (response.status === 200) {
        const { email, with_link, development } = await response.json()
        expect(email).toBe(EMAIL)
        expect(with_link).toBe(true)
        expect(development?.link?.split("#")[0]).toBe("http://localhost/login")
    }
})

// What someone opening a job's approval page, logged out, is sent back to
const APPROVAL = "/admin/approve/4f1c9d3e-2b7a-4c55-9d0e-8a1b2c3d4e5f"

test("asked for on a page of the admin, a login lands there, by the email's link and by the code", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { client } = await teamApi()
    const start = async () => {
        const response = await client.api.auth.start.$post({
            json: { email: EMAIL, to: APPROVAL }
        })
        if (response.status !== 200) {
            throw new Error("The login didn't start")
        }
        const { development } = await response.json()
        return {
            code: development?.code ?? "",
            link: new URL(development?.link ?? "")
        }
    }

    // The link: /login, with the page, which /login follows as `ownPath`
    // reads it, once its token has logged them in
    const by_link = await start()
    expect(by_link.link.origin).toBe("http://localhost")
    expect(by_link.link.pathname).toBe("/login")
    expect(ownPath(by_link.link.searchParams.get("to"))).toBe(APPROVAL)
    const opened = await client.api.auth.verify.$post({
        json: { token: by_link.link.hash.slice(1) }
    })
    expect(opened.status).toBe(200)

    // The code: typed on the page itself, which is where it leaves them
    const by_code = await start()
    const typed = await client.api.auth.verify.$post({
        json: { email: EMAIL, code: by_code.code }
    })
    expect(typed.status).toBe(200)
})

test.each([
    "https://elsewhere.example",
    "//elsewhere.example",
    "/\\elsewhere.example",
    "/\t/elsewhere.example",
    "/admin/../..//elsewhere.example",
    "javascript:alert(1)",
    "admin",
    ""
])("a login email never sends anyone to another site: %j", async (to) => {
    const infra = standInInfra()
    const startLogin = vi.spyOn(infra, "startLogin")
    const { client } = await teamApi({ infra })
    const response = await client.api.auth.start.$post({
        json: { email: EMAIL, to }
    })
    expect(response.status).toBe(400)
    const { error } = api_failure.parse(await response.json())
    expect(error.issues?.map((issue) => issue.path)).toEqual(["to"])
    expect(startLogin).not.toHaveBeenCalled()
    // And /login itself follows nothing of the kind, whoever wrote the link
    expect(ownPath(to)).toBeNull()
})

test("a page too long for a link in an email is left out, and the login still works", async () => {
    const { client } = await teamApi()
    const response = await client.api.auth.start.$post({
        json: { email: EMAIL, to: `/admin?find=${"&".repeat(800)}` }
    })
    expect(response.status).toBe(200)
    if (response.status === 200) {
        const { development } = await response.json()
        expect(development?.link?.split("#")[0]).toBe("http://localhost/login")
    }
})

test("the address is trimmed and lowercased, so it's one user however it's typed", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { client, database } = await teamApi()
    for (const typed of [" Ada@Example.com ", "ada@example.com"]) {
        const { code } = await emailed(client, typed)
        const verified = await client.api.auth.verify.$post({
            json: { email: typed, code }
        })
        expect(verified.status).toBe(200)
    }
    expect(await database.select().from(users)).toHaveLength(1)
})

test("logging in again ends this browser's last session", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { client, database } = await teamApi()
    const first = await emailed(client)
    const before = await client.api.auth.verify.$post({
        json: { email: EMAIL, code: first.code }
    })
    const cookie = sessionCookie(before) ?? ""

    const second = await emailed(client)
    await client.api.auth.verify.$post(
        { json: { email: EMAIL, code: second.code } },
        { headers: { cookie } }
    )
    const rows = await database.select().from(sessions)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.token_hash).not.toBe(
        await sha256(cookie.replace("session=", ""))
    )
})

test("a wrong code says how many tries are left, and the right one still works", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { client } = await teamApi()
    const { code } = await emailed(client)
    const wrong = code === "000000" ? "111111" : "000000"

    const refused = await client.api.auth.verify.$post({
        json: { email: EMAIL, code: wrong }
    })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({
        error: { reason: "wrong-code", attempts_left: 4 }
    })

    const verified = await client.api.auth.verify.$post({
        json: { email: EMAIL, code }
    })
    expect(verified.status).toBe(200)
})

test("a spent link is refused", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { client } = await teamApi()
    const { token } = await emailed(client)
    await client.api.auth.verify.$post({ json: { token } })
    const again = await client.api.auth.verify.$post({ json: { token } })
    expect(again.status).toBe(400)
    expect(api_failure.parse(await again.json()).error.reason).toBe("no-link")
})

test("an address that isn't one is refused before Infra is asked", async () => {
    const { client } = await teamApi()
    const response = await client.api.auth.start.$post({
        json: { email: "not an address" }
    })
    expect(response.status).toBe(400)
    const { error } = api_failure.parse(await response.json())
    expect(error.reason).toBe("invalid")
    expect(error.issues?.map((issue) => issue.path)).toEqual(["email"])
})

test.each(["1234", "12345", "1234567", "123456789012"])(
    "a code that isn't six digits (%s) is refused 400 invalid before Infra is asked",
    async (code) => {
        const infra = standInInfra()
        const verifyLogin = vi.spyOn(infra, "verifyLogin")
        const { client } = await teamApi({ infra })
        const response = await client.api.auth.verify.$post({
            json: { email: EMAIL, code }
        })
        expect(response.status).toBe(400)
        const { error } = api_failure.parse(await response.json())
        expect(error.reason).toBe("invalid")
        expect(verifyLogin).not.toHaveBeenCalled()
    }
)

// An Infra that refuses every login the same way
function refusing(
    start: Awaited<ReturnType<Infra["startLogin"]>>,
    verify: Awaited<ReturnType<Infra["verifyLogin"]>> = {
        ok: false,
        error: { reason: "unavailable", message: "Infra is down." }
    }
): Infra {
    return {
        ...standInInfra(),
        startLogin: async () => start,
        verifyLogin: async () => verify,
        fileComment: async () => ({
            ok: false,
            error: { reason: "unavailable", message: "Infra is down." }
        })
    }
}

test("Infra's limits are answered 429, with when to ask again", async () => {
    const { client } = await teamApi({
        infra: refusing({
            ok: false,
            error: {
                reason: "rate-limited",
                limit: "address",
                retry_after: 1800,
                message: "Ask again in about 30 minutes."
            }
        })
    })
    const response = await client.api.auth.start.$post({
        json: { email: EMAIL }
    })
    expect(response.status).toBe(429)
    expect(response.headers.get("Retry-After")).toBe("1800")
    const { error } = api_failure.parse(await response.json())
    expect(error).toMatchObject({
        reason: "rate-limited",
        retry_after: 1800
    })
})

test("why Infra failed reaches the business's own people and a dev server, never a visitor", async () => {
    vi.stubEnv("DEV", false)
    onTestFinished(() => {
        vi.unstubAllEnvs()
    })
    const cause =
        "No one can log in: INFRA_SECRET_KEY isn't set on the app's service in Railway."
    const { client } = await teamApi({
        infra: refusing(
            { ok: false, error: { reason: "unavailable", message: cause } },
            { ok: false, error: { reason: "unavailable", message: cause } }
        ),
        access: {
            team: [
                {
                    slug: "grace",
                    first_name: "Grace",
                    last_name: "Hopper",
                    email: "grace@example.com"
                }
            ],
            roles: ACCESS.roles
        }
    })
    async function failed(response: Response | { json(): Promise<unknown> }) {
        return api_failure.parse(await response.json()).error
    }

    // One of the team, by the address they typed, is told why, with the
    // same plain message a visitor gets
    const team = await client.api.auth.start.$post({
        json: { email: "Grace@Example.com" }
    })
    expect(team.status).toBe(503)
    expect(await failed(team)).toEqual({
        reason: "unavailable",
        message: "Login isn't working right now. Try again soon.",
        cause
    })
    const team_code = await client.api.auth.verify.$post({
        json: { email: "grace@example.com", code: "123456" }
    })
    expect((await failed(team_code)).cause).toBe(cause)

    // Nor is anyone else, nor a link, which names no one in a build
    const visitor = await client.api.auth.verify.$post({
        json: { email: EMAIL, code: "123456" }
    })
    expect((await failed(visitor)).cause).toBeUndefined()
    const link = await client.api.auth.verify.$post({
        json: { token: "a".repeat(43) }
    })
    expect((await failed(link)).cause).toBeUndefined()

    // A dev server tells whoever's there
    vi.stubEnv("DEV", true)
    const developer = await client.api.auth.verify.$post({
        json: { email: EMAIL, code: "123456" }
    })
    expect((await failed(developer)).cause).toBe(cause)
})

test("an email that didn't go out is 502, and an Infra that can't be asked 503", async () => {
    const not_sent = await teamApi({
        infra: refusing({
            ok: false,
            error: { reason: "not-sent", message: "Resend refused it." }
        })
    })
    const response = await not_sent.client.api.auth.start.$post({
        json: { email: EMAIL }
    })
    expect(response.status).toBe(502)

    const down = await teamApi({
        infra: refusing({
            ok: false,
            error: { reason: "unavailable", message: "Infra is down." }
        })
    })
    const started = await down.client.api.auth.start.$post({
        json: { email: EMAIL }
    })
    expect(started.status).toBe(503)
    const verified = await down.client.api.auth.verify.$post({
        json: { token: "a".repeat(43) }
    })
    expect(verified.status).toBe(503)
    expect(api_failure.parse(await verified.json()).error.reason).toBe(
        "unavailable"
    )
})

test("logging out ends the session and clears the cookie", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { client, database } = await teamApi()
    const { code } = await emailed(client)
    const verified = await client.api.auth.verify.$post({
        json: { email: EMAIL, code }
    })
    const cookie = sessionCookie(verified) ?? ""

    const logged_out = await client.api.auth.logout.$post(
        {},
        { headers: { cookie } }
    )
    expect(logged_out.status).toBe(200)
    expect(logged_out.headers.get("Set-Cookie")).toMatch(/session=;/)
    expect(await database.select().from(sessions)).toHaveLength(0)

    const session = await client.api.auth.session.$get(
        {},
        { headers: { cookie } }
    )

    if (session.status !== 200) {
        throw new Error("No session answered")
    }
    expect(await session.json()).toMatchObject({
        user: null,
        permissions: null
    })
})

// A user logged in through the API, with their session's cookie
async function loggedInUser(api: Awaited<ReturnType<typeof testApi>>) {
    const { code } = await emailed(api.client)
    const verified = await api.client.api.auth.verify.$post({
        json: { email: EMAIL, code }
    })
    const cookie = sessionCookie(verified) ?? ""
    return { cookie, token_hash: await sha256(cookie.replace("session=", "")) }
}

// Sets when the session behind this hash runs out
async function expiresIn(database: Database, token_hash: string, days: number) {
    await database
        .update(sessions)
        .set({ expires_at: fromNow(days * DAY) })
        .where(eq(sessions.token_hash, token_hash))
}

test("a session that has run out logs no one in", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const api = await teamApi()
    const { cookie, token_hash } = await loggedInUser(api)
    await expiresIn(api.database, token_hash, -1)
    const session = await api.client.api.auth.session.$get(
        {},
        { headers: { cookie } }
    )
    if (session.status !== 200) {
        throw new Error("No session answered")
    }
    expect(await session.json()).toMatchObject({
        user: null,
        permissions: null
    })
})

test("a session in use is renewed for its whole lifetime, at most once a day", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const api = await teamApi()
    const { cookie, token_hash } = await loggedInUser(api)

    // Just started: nothing to renew
    const fresh = await api.client.api.auth.session.$get(
        {},
        { headers: { cookie } }
    )
    expect(fresh.headers.get("Set-Cookie")).toBeNull()

    // Ten days left: renewed to 30, cookie and all
    await expiresIn(api.database, token_hash, 10)
    const renewed = await api.client.api.auth.session.$get(
        {},
        { headers: { cookie } }
    )
    expect(renewed.headers.get("Set-Cookie")).toMatch(/session=/)
    const [row] = await api.database
        .select({ expires_at: sessions.expires_at })
        .from(sessions)
    expect(row?.expires_at.getTime()).toBeGreaterThan(Date.now() + 29 * DAY)
})

test("loggedIn lets a live session through with its user, and answers 401 without one", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const api = await teamApi()
    const { cookie } = await loggedInUser(api)

    // A route of the test's own behind it, on the same database, with the
    // team, which the middleware reads each user's names and role from
    const app = new Hono<ApiEnvironment>()
        .use(withVariables(() => ({ ...api.variables, access: TEAM })))
        .get("/private", loggedIn, (context) =>
            context.json({
                email: context.var.user.email,
                role: context.var.user.role
            })
        )

    const allowed = await app.request("/private", { headers: { cookie } })
    expect(await allowed.json()).toEqual({ email: EMAIL, role: "owner" })

    const refused = await app.request("/private")
    expect(refused.status).toBe(401)
    expect(api_failure.parse(await refused.json()).error.reason).toBe(
        "logged-out"
    )
})

test("someone listed logs in with the names and role the list gives, and their first login tells the rest of the team, once", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const api = await teamApi()
    for (let time = 0; time < 2; time++) {
        const { code } = await emailed(api.client)
        const verified = await api.client.api.auth.verify.$post(
            { json: { email: EMAIL, code } },
            { headers: { "User-Agent": "Test browser" } }
        )
        expect(verified.status).toBe(200)
        if (verified.status === 200) {
            expect(await verified.json()).toMatchObject({
                user: {
                    slug: "ada",
                    email: EMAIL,
                    name: "Ada Lovelace",
                    first_name: "Ada",
                    last_name: "Lovelace",
                    role: "owner"
                }
            })
        }
    }
    const [user] = await api.database.select().from(users)
    const [session] = await api.database.select().from(sessions)
    expect(session?.user_agent).toBe("Test browser")
    // `user-added`, queued in the login's own transaction, since no
    // server's start had made them yet, named for them, so once
    expect(await api.queued()).toEqual([
        {
            workflow: "tell-team-of-new-member",
            input: { user_id: user?.id, email: EMAIL },
            id: `tell-team-of-new-member-${user?.id}`,
            queue: "background"
        }
    ])
    expect(api.started).toEqual([])
})

test("only the list lets anyone in: taken off it, someone is logged out at their next request, and listed again, back", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const api = await teamApi()
    const { cookie } = await loggedInUser(api)
    const headers = { headers: { cookie } }
    expect((await api.client.api.users.$get({}, headers)).status).toBe(200)

    // Taken off the list: the same session is no one's at once
    const listed = api.team.splice(0)
    expect((await api.client.api.users.$get({}, headers)).status).toBe(401)
    const session = await api.client.api.auth.session.$get({}, headers)
    if (session.status !== 200) {
        throw new Error("No session answered")
    }
    expect(await session.json()).toMatchObject({
        user: null,
        permissions: null
    })

    // Listed again, with the same slug: the same session counts again
    api.team.push(...listed)
    expect((await api.client.api.users.$get({}, headers)).status).toBe(200)
})

test("the session carries the phone the list gives someone, or null, from their next request", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const api = await teamApi()
    const { cookie } = await loggedInUser(api)
    async function phone() {
        const session = await api.client.api.auth.session.$get(
            {},
            { headers: { cookie } }
        )
        if (session.status !== 200) {
            throw new Error("No session answered")
        }
        return (await session.json()).user?.phone
    }
    expect(await phone()).toBeNull()

    api.team.splice(0, 1, { ...ADA, phone: "+15125550143" })
    expect(await phone()).toBe("+15125550143")
})

// Ada's entry with another address, as an owner edits it in place
function movedTo(api: Awaited<ReturnType<typeof testApi>>, email: string) {
    api.team.splice(0, 1, { ...ADA, email })
}

// Logs in with the emailed code, and answers the verify's response
async function verifiedAs(
    api: Awaited<ReturnType<typeof testApi>>,
    email: string
) {
    const { code } = await emailed(api.client, email)
    return await api.client.api.auth.verify.$post({ json: { email, code } })
}

test("listed with another address, someone's session stops counting at once, and the new address logs in to the same row, ending the old one's", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const api = await teamApi()
    const { cookie } = await loggedInUser(api)
    const headers = { headers: { cookie } }
    const [before] = await api.database.select().from(users)

    movedTo(api, "ada@lovelace.dev")
    expect((await api.client.api.users.$get({}, headers)).status).toBe(401)

    const verified = await verifiedAs(api, "ada@lovelace.dev")
    expect(verified.status).toBe(200)
    expect(await api.database.select().from(users)).toEqual([
        expect.objectContaining({ id: before?.id, email: "ada@lovelace.dev" })
    ])
    // The only session left is the one just started
    const fresh = sessionCookie(verified) ?? ""
    expect(
        await api.database
            .select({ token_hash: sessions.token_hash })
            .from(sessions)
    ).toEqual([{ token_hash: await sha256(fresh.replace("session=", "")) }])
    expect((await api.client.api.users.$get({}, headers)).status).toBe(401)
})

test("someone listed with an address a deactivated row holds logs in, as themselves", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const api = await teamApi()
    await loggedInUser(api)
    const [ada] = await api.database.select().from(users)
    await api.database.insert(users).values({
        slug: "sam",
        email: "ada@lovelace.dev",
        deactivated_at: new Date()
    })

    movedTo(api, "ada@lovelace.dev")
    const verified = await verifiedAs(api, "ada@lovelace.dev")
    expect(verified.status).toBe(200)
    if (verified.status !== 200) {
        throw new Error("The login didn't verify")
    }
    const logged_in = await verified.json()
    expect("user" in logged_in && logged_in.user.id).toBe(ada?.id)
})

test("a row that has to take a new address waits while Infra doesn't end Claude's connections as it, answering 503", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const infra = standInInfra()
    const api = await teamApi({ infra })
    await loggedInUser(api)

    vi.spyOn(infra, "endAgentConnections").mockResolvedValue({
        ok: false,
        error: { reason: "unavailable", message: "Infra didn't answer" }
    })
    movedTo(api, "ada@lovelace.dev")
    const verified = await verifiedAs(api, "ada@lovelace.dev")
    expect(verified.status).toBe(503)
    expect(api_failure.parse(await verified.json())).toMatchObject({
        error: { reason: "unavailable" }
    })
    // Set aside, under the address it had, with no session
    const [row] = await api.database.select().from(users)
    expect(row).toMatchObject({ email: "ada@example.com" })
    expect(row?.deactivated_at).not.toBeNull()
    expect(await api.database.select().from(sessions)).toEqual([])
})

test("a session whose person was deactivated logs no one in, even while they're listed", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const api = await teamApi()
    const { cookie } = await loggedInUser(api)
    await api.database
        .update(users)
        .set({ deactivated_at: new Date() })
        .where(eq(users.slug, "ada"))
    const session = await api.client.api.auth.session.$get(
        {},
        { headers: { cookie } }
    )
    if (session.status !== 200) {
        throw new Error("No session answered")
    }
    expect((await session.json()).user).toBeNull()
})

test("anyone not on the team is refused before Infra is asked, so nothing is emailed to them", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const asked: string[] = []
    const stand_in = standInInfra()
    const api = await teamApi({
        infra: {
            ...stand_in,
            startLogin: async (request) => {
                asked.push(request.address)
                return await stand_in.startLogin(request)
            },
            verifyLogin: (proof) => stand_in.verifyLogin(proof),
            fileComment: (comment) => stand_in.fileComment(comment)
        }
    })

    const stranger = await api.client.api.auth.start.$post({
        json: { email: "stranger@example.com" }
    })
    expect(stranger.status).toBe(403)
    expect(api_failure.parse(await stranger.json()).error.reason).toBe(
        "not-listed"
    )
    expect(asked).toEqual([])

    // Ada, on the team, logs in
    const { code } = await emailed(api.client)
    const ada = await api.client.api.auth.verify.$post({
        json: { email: EMAIL, code }
    })
    expect(ada.status).toBe(200)
    expect(asked).toEqual([EMAIL])
})

test("starting logins is counted per network, so a list of addresses can't be walked", async () => {
    const logs = listenToLogs()
    const api = await teamApi()
    const start = (email: string, ip: string) =>
        api.client.api.auth.start.$post(
            { json: { email } },
            { headers: { "X-Real-IP": ip } }
        )
    for (let tried = 0; tried < 20; tried++) {
        const answered = await start(
            `stranger${tried}@example.com`,
            "203.0.113.7"
        )
        expect(answered.status).toBe(403)
    }
    const walked = await start("one-more@example.com", "203.0.113.7")
    expect(walked.status).toBe(429)
    expect(walked.headers.get("Retry-After")).not.toBeNull()
    expect(api_failure.parse(await walked.json()).error.reason).toBe("too-many")
    // Logged once, however many more it tries
    await start("another@example.com", "203.0.113.7")
    expect(
        logs
            .lines("A request was refused")
            .filter(({ reason }) => reason === "too-many")
    ).toMatchObject([{ email: "one-more@example.com", ip: "203.0.113.7" }])
    // Another network is counted on its own
    expect((await start(EMAIL, "198.51.100.1")).status).toBe(200)
})

test("the session says what its person may do in each area", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const api = await teamApi({
        access: {
            team: [{ ...ADA, role: "member" }],
            roles: { ...ACCESS.roles, member: { workflows: "read" } }
        }
    })
    const { cookie } = await loggedInUser(api)
    const session = await api.client.api.auth.session.$get(
        {},
        { headers: { cookie } }
    )
    if (session.status !== 200) {
        throw new Error("No session answered")
    }
    // The template's areas, whatever areas the app adds of its own
    expect((await session.json()).permissions).toMatchObject({
        team: "none",
        workflows: "read",
        jobs: "none",
        files: "none"
    })
})
