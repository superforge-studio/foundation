import { eq, isNull } from "drizzle-orm"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { z } from "zod"
import type { Access } from "@/backend/auth/access"
import { ACCESS } from "@/backend/auth/app"
import { type Infra, standInAgentToken, standInInfra } from "@/backend/infra"
import { testApi } from "@/backend/tests/support/api"
import { logInAs, sessionCookie } from "@/backend/tests/support/login"
import { syncTeam } from "@/backend/users/sync"
import { login_links, sessions, users } from "@/database/schema"
import { DAY, MINUTE } from "@/utilities/primitives/durations"
import type { AgentScope } from "@/utilities/schemas/agents"
import { api_failure } from "@/utilities/schemas/failures"

// A login link one of the team makes for another, to text them
// (../routes.ts): only by whoever may change the team, for someone on the
// list whose role does no more than theirs, landing on a page of the app's
// own, once. Who made it, for whom and through what is logged; the link
// never is. One Claude or an API token made starts a session that's theirs
// too: ending them ends it, and it can't make a link, a token or let Claude
// in until its person logs in with their email.

const ADA = "ada@example.com"

// Grace, on the list as a member, who hasn't logged in
const GRACE = {
    slug: "grace",
    first_name: "Grace",
    last_name: "Hopper",
    email: "grace@example.com",
    role: "member"
} as const

let logged: ReturnType<typeof vi.spyOn>

beforeEach(() => {
    logged = vi.spyOn(console, "info").mockImplementation(() => {})
})

test("an owner's link logs someone in once, on the page it says, and only who made it for whom is logged", async () => {
    const api = await testApi()
    const ada = await logInAs(api, ADA)
    api.team.push(GRACE)

    const { link, expires_at } = await madeLink(
        await linkFor(api, ada.cookie, "grace", {
            to: "/admin/needs?view=week"
        })
    )
    const url = new URL(link)
    expect(`${url.origin}${url.pathname}`).toBe("http://localhost/login")
    expect(url.searchParams.get("to")).toBe("/admin/needs?view=week")
    // A day to open it, since a text may be read later than an email
    // someone waits for
    const lasts = new Date(expires_at).getTime() - Date.now()
    expect(lasts).toBeGreaterThan(DAY - MINUTE)
    expect(lasts).toBeLessThanOrEqual(DAY)
    expect(logged).toHaveBeenCalledWith("Login link made", {
        user_id: ada.id,
        user_email: ADA,
        for: "grace",
        with: "session"
    })

    // Opening it, and pressing once, logs Grace in, on this browser
    const token = url.hash.slice(1)
    const verified = await api.client.api.auth.verify.$post({
        json: { token }
    })
    expect(verified.status).toBe(200)
    const answer = await verified.json()
    expect("user" in answer && answer.user.slug).toBe("grace")
    const grace = await api.client.api.auth.session.$get(
        {},
        { headers: { cookie: sessionCookie(verified) } }
    )
    const session = await grace.json()
    expect("user" in session && session.user?.email).toBe("grace@example.com")
    expect(logged).toHaveBeenCalledWith("Logged in", {
        user_id: "user" in answer ? answer.user.id : null,
        user_email: GRACE.email,
        name: expect.any(String),
        ip: "127.0.0.1",
        with: "link"
    })

    // Once
    const again = await api.client.api.auth.verify.$post({ json: { token } })
    expect(again.status).toBe(400)
    expect(api_failure.parse(await again.json()).error.reason).toBe("no-link")

    // And nothing logged held the link
    expect(JSON.stringify(logged.mock.calls)).not.toContain(token)
})

test("a link lands on the admin unless it says", async () => {
    const api = await testApi()
    const ada = await logInAs(api, ADA)
    api.team.push(GRACE)
    const { link } = await madeLink(await linkFor(api, ada.cookie, "grace", {}))
    expect(new URL(link).searchParams.get("to")).toBe("/admin")
})

test("a page that isn't the app's own is refused, so a link never sends anyone elsewhere", async () => {
    const api = await testApi()
    const ada = await logInAs(api, ADA)
    api.team.push(GRACE)
    for (const to of [
        "//elsewhere.com/admin",
        "https://elsewhere.com/admin",
        "/\\elsewhere.com",
        "/\t/elsewhere.com",
        "admin",
        "/admin#top",
        "/admin/../login"
    ]) {
        const refused = await linkFor(api, ada.cookie, "grace", { to })
        expect(refused.status, to).toBe(400)
        expect(api_failure.parse(await refused.json()).error.reason).toBe(
            "invalid"
        )
    }
})

test("someone who can only read the team is refused, saying what it needed", async () => {
    const api = await testApi()
    await logInAs(api, ADA)
    const grace = await logInAs(api, GRACE.email, "member")
    const refused = await linkFor(api, grace.cookie, "ada", {})
    expect(refused.status).toBe(403)
    expect(api_failure.parse(await refused.json()).error).toMatchObject({
        reason: "not-permitted",
        area: "team",
        level: "write"
    })
})

// A team whose members may change the team, and nothing else
const MANAGING: Access = {
    team: [],
    roles: { ...ACCESS.roles, member: { team: "write" } }
}

test("a link is only for someone whose role does no more than the maker's", async () => {
    const api = await testApi({ access: MANAGING })
    await logInAs(api, ADA)
    const grace = await logInAs(api, GRACE.email, "member")
    api.team.push({
        slug: "linus",
        first_name: "Linus",
        last_name: "Torvalds",
        email: "linus@example.com",
        role: "member"
    })

    // Not the owner, who may do everything
    const owner = await linkFor(api, grace.cookie, "ada", {})
    expect(owner.status).toBe(403)
    expect(api_failure.parse(await owner.json()).error).toEqual({
        reason: "above-you",
        message:
            "Ada Example's role can do more than yours, so you can't make a link that logs in as them"
    })

    // Another member, and herself, on another device
    expect((await linkFor(api, grace.cookie, "linus", {})).status).toBe(200)
    expect((await linkFor(api, grace.cookie, "grace", {})).status).toBe(200)
})

test("no link for anyone the list doesn't have, or has taken off", async () => {
    const api = await testApi()
    const ada = await logInAs(api, ADA)
    await api.database.insert(users).values({
        slug: "linus",
        email: "linus@example.com",
        deactivated_at: new Date()
    })
    for (const slug of ["nobody", "linus"]) {
        const refused = await linkFor(api, ada.cookie, slug, {})
        expect(refused.status).toBe(404)
        expect(api_failure.parse(await refused.json()).error.reason).toBe(
            "not-listed"
        )
    }
})

test("Infra's limits say when to try again, and why it's down goes to the team", async () => {
    const stand_in = standInInfra()
    const limited = await testApi({
        infra: {
            ...stand_in,
            makeLoginLink: async () => ({
                ok: false,
                error: {
                    reason: "rate-limited",
                    message: "Five an hour to one inbox",
                    limit: "address",
                    retry_after: 42
                }
            })
        }
    })
    const ada = await logInAs(limited, ADA)
    limited.team.push(GRACE)
    const refused = await linkFor(limited, ada.cookie, "grace", {})
    expect(refused.status).toBe(429)
    expect(refused.headers.get("Retry-After")).toBe("42")
    expect(api_failure.parse(await refused.json()).error).toMatchObject({
        reason: "rate-limited",
        retry_after: 42
    })

    const down = await testApi({
        infra: {
            ...stand_in,
            makeLoginLink: async () => ({
                ok: false,
                error: {
                    reason: "unavailable",
                    message: "link_to isn't on one of the project's domains"
                }
            })
        }
    })
    const owner = await logInAs(down, ADA)
    down.team.push(GRACE)
    const failed = await linkFor(down, owner.cookie, "grace", {})
    expect(failed.status).toBe(503)
    expect(api_failure.parse(await failed.json()).error).toMatchObject({
        reason: "unavailable",
        cause: "link_to isn't on one of the project's domains"
    })
})

// The link a request for one answered, which fails the test if it didn't
async function madeLink(response: Awaited<ReturnType<typeof linkFor>>) {
    if (response.status !== 200) {
        throw new Error(`No link was made: ${response.status}`)
    }
    return await response.json()
}

// Asks for a login link for `slug`, as whoever's logged in with `cookie`
async function linkFor(
    api: Awaited<ReturnType<typeof testApi>>,
    cookie: string,
    slug: string,
    json: { to?: string }
) {
    return await api.client.api.users[":slug"]["login-links"].$post(
        { param: { slug }, json },
        { headers: { cookie } }
    )
}

describe("made by Claude or an API token", () => {
    test("an API token that may act makes one, and revoking it ends the session it started", async () => {
        const api = await testApi()
        const ada = await logInAs(api, ADA)
        api.team.push(GRACE)
        const { token, api_token } = await madeToken(api, ada.cookie)

        const made = await withToken(
            api,
            token,
            "/api/users/grace/login-links",
            {
                method: "POST",
                body: { to: "/admin/account" }
            }
        )
        const { link } = await linkFrom(made)
        expect(logged).toHaveBeenCalledWith("Login link made", {
            user_id: ada.id,
            user_email: ADA,
            for: "grace",
            with: "token",
            made_through: api_token.id
        })
        const grace = await opened(api, link)
        expect(logged).toHaveBeenCalledWith("Logged in", {
            user_id: expect.any(String),
            user_email: GRACE.email,
            name: expect.any(String),
            ip: "127.0.0.1",
            with: "link",
            made_through: api_token.id
        })
        expect(await whoIs(api, grace)).toBe("grace@example.com")
        expect(JSON.stringify(logged.mock.calls)).not.toContain(
            new URL(link).hash.slice(1)
        )

        // Ada's other browser, and anyone else's session, stays
        const revoked = await api.client.api.account.tokens[":id"].$delete(
            { param: { id: api_token.id } },
            { headers: { cookie: ada.cookie } }
        )
        expect(revoked.status).toBe(200)
        expect(await whoIs(api, grace)).toBeNull()
        expect(await whoIs(api, ada.cookie)).toBe(ADA)
    })

    test("its link, not used yet, is cancelled when the token is revoked", async () => {
        const api = await testApi()
        const ada = await logInAs(api, ADA)
        api.team.push(GRACE)
        const { token, api_token } = await madeToken(api, ada.cookie)
        const { link } = await linkFrom(
            await withToken(api, token, "/api/users/grace/login-links", {
                method: "POST",
                body: {}
            })
        )
        await api.client.api.account.tokens[":id"].$delete(
            { param: { id: api_token.id } },
            { headers: { cookie: ada.cookie } }
        )
        const refused = await api.client.api.auth.verify.$post({
            json: { token: new URL(link).hash.slice(1) }
        })
        expect(refused.status).toBe(400)
        expect(api_failure.parse(await refused.json()).error.reason).toBe(
            "link-cancelled"
        )
    })

    test("a token that may only read can't make one", async () => {
        const api = await testApi()
        const ada = await logInAs(api, ADA)
        const { token } = await madeToken(api, ada.cookie, ["read"])
        const refused = await withToken(
            api,
            token,
            "/api/users/ada/login-links",
            {
                method: "POST",
                body: {}
            }
        )
        expect(refused.status).toBe(403)
        expect(api_failure.parse(await refused.json()).error.reason).toBe(
            "read-only"
        )
    })

    test("its session can't make a link, an API token or let Claude in, until its person logs in with their email", async () => {
        const api = await testApi()
        const ada = await logInAs(api, ADA)
        const { token } = await madeToken(api, ada.cookie)
        // A link for Ada herself, whose role may make links
        const { link } = await linkFrom(
            await withToken(api, token, "/api/users/ada/login-links", {
                method: "POST",
                body: {}
            })
        )
        const linked = await opened(api, link)
        expect(await whoIs(api, linked)).toBe(ADA)
        // Anything else is hers to do
        const team = await api.client.api.users.$get(
            {},
            { headers: { cookie: linked } }
        )
        expect(team.status).toBe(200)

        const refused = [
            await linkFor(api, linked, "ada", {}),
            await api.client.api.account.tokens.$post(
                {
                    json: {
                        name: "Another",
                        scopes: ["read", "act"],
                        expires_in_days: null
                    }
                },
                { headers: { cookie: linked } }
            ),
            await api.client.api.connect[":request_id"].$get(
                { param: { request_id: REQUEST } },
                { headers: { cookie: linked } }
            ),
            await api.client.api.connect[":request_id"].allow.$post(
                {
                    param: { request_id: REQUEST },
                    json: { scopes: ["read"] }
                },
                { headers: { cookie: linked } }
            )
        ]
        for (const response of refused) {
            expect(response.status).toBe(403)
            expect(api_failure.parse(await response.json()).error).toEqual({
                reason: "email-login-needed",
                message:
                    "You're logged in with a link a connected app or an API token made. Log out and log in with your email to do this."
            })
        }

        // Logged in with her email, she may
        const again = await logInAs(api, ADA)
        expect((await linkFor(api, again.cookie, "ada", {})).status).toBe(200)
    })

    test("a link someone made in a browser starts a session that may do everything", async () => {
        const api = await testApi()
        const ada = await logInAs(api, ADA)
        const { link } = await linkFrom(
            await linkFor(api, ada.cookie, "ada", {})
        )
        const linked = await opened(api, link)
        expect((await linkFor(api, linked, "ada", {})).status).toBe(200)
        expect(await api.database.select().from(login_links)).toEqual([])
    })

    test("Claude makes one, and ending its connection ends the session it started", async () => {
        const { infra, connected, ended } = connecting()
        const api = await testApi({ infra })
        const ada = await logInAs(api, ADA)
        api.team.push(GRACE)
        const claude = await claudeToken(ada.id)
        connected.push(claude.connection)
        const made = await withToken(
            api,
            claude.token,
            "/api/users/grace/login-links",
            {
                method: "POST",
                body: { to: "/admin" }
            }
        )
        const grace = await opened(api, (await linkFrom(made)).link)
        expect(await whoIs(api, grace)).toBe("grace@example.com")
        const [started] = await api.database
            .select({
                made_through: sessions.made_through,
                made_by: sessions.made_by
            })
            .from(sessions)
            .innerJoin(users, eq(sessions.user_id, users.id))
            .where(eq(users.slug, "grace"))
        expect(started?.made_by).toBe(ada.id)
        expect(started?.made_through).toBe(claude.connection)

        // Claude's token can't end its own connection; Ada can
        const ending = await api.client.api.account.connections[
            ":connection_id"
        ].$delete(
            { param: { connection_id: claude.connection } },
            { headers: { cookie: ada.cookie } }
        )
        expect(ending.status).toBe(200)
        expect(ended).toEqual([claude.connection])
        expect(await whoIs(api, grace)).toBeNull()

        // Its token hasn't run out, and makes no link that would outlive it
        const after = await withToken(
            api,
            claude.token,
            "/api/users/grace/login-links",
            { method: "POST", body: {} }
        )
        expect(after.status).toBe(401)
        expect(api_failure.parse(await after.json()).error.reason).toBe(
            "disconnected"
        )
        expect(await usableLinks(api)).toEqual([])
    })

    test("a link made while its connection is being ended isn't answered or usable", async () => {
        const { infra, connected } = connecting()
        const api = await testApi({
            infra: {
                ...infra,
                // Ended as Infra makes the link
                makeLoginLink: async (asked) => {
                    connected.length = 0
                    return await infra.makeLoginLink(asked)
                }
            }
        })
        const ada = await logInAs(api, ADA)
        const { token, connection } = await claudeToken(ada.id)
        connected.push(connection)
        const refused = await withToken(
            api,
            token,
            "/api/users/ada/login-links",
            { method: "POST", body: {} }
        )
        expect(refused.status).toBe(401)
        expect(await usableLinks(api)).toEqual([])
    })

    test("no link is answered while Infra can't say whether the connection stands", async () => {
        const { infra } = connecting()
        const api = await testApi({
            infra: {
                ...infra,
                agentConnections: async () => ({
                    ok: false,
                    error: { reason: "unavailable", message: "No answer" }
                })
            }
        })
        const ada = await logInAs(api, ADA)
        const { token } = await claudeToken(ada.id)
        const refused = await withToken(
            api,
            token,
            "/api/users/ada/login-links",
            { method: "POST", body: {} }
        )
        expect(refused.status).toBe(503)
        expect(await usableLinks(api)).toEqual([])
    })

    test("taking its person off the team ends the sessions their tokens' and Claude's links started", async () => {
        const { infra, connected } = connecting()
        const api = await testApi({ access: MANAGING, infra })
        await logInAs(api, ADA)
        // Grace, a member who may change the team
        const grace = await logInAs(api, GRACE.email, "member")
        api.team.push({
            slug: "linus",
            first_name: "Linus",
            last_name: "Torvalds",
            email: "linus@example.com",
            role: "member"
        })
        const { token } = await madeToken(api, grace.cookie)
        const through_token = await opened(
            api,
            (
                await linkFrom(
                    await withToken(
                        api,
                        token,
                        "/api/users/linus/login-links",
                        {
                            method: "POST",
                            body: {}
                        }
                    )
                )
            ).link
        )
        const claude = await claudeToken(grace.id)
        connected.push(claude.connection)
        const through_claude = await opened(
            api,
            (
                await linkFrom(
                    await withToken(
                        api,
                        claude.token,
                        "/api/users/linus/login-links",
                        {
                            method: "POST",
                            body: {}
                        }
                    )
                )
            ).link
        )
        expect(await whoIs(api, through_token)).toBe("linus@example.com")
        expect(await whoIs(api, through_claude)).toBe("linus@example.com")

        const at = api.team.findIndex(({ slug }) => slug === "grace")
        api.team.splice(at, 1)
        await syncTeam(api.database, standInInfra(), {
            team: api.team,
            roles: MANAGING.roles
        })
        expect(await whoIs(api, through_token)).toBeNull()
        expect(await whoIs(api, through_claude)).toBeNull()
    })
})

// The Allow page's request, which the session is refused before Infra is
// asked of
const REQUEST = "0f3b2c1d-9e8a-4b7c-8d6e-5f4a3b2c1d0e"

type Api = Awaited<ReturnType<typeof testApi>>

// The link a token's or Claude's request for one answered, which fails the
// test if it didn't
async function linkFrom(response: Response) {
    if (response.status !== 200) {
        throw new Error(`No link was made: ${response.status}`)
    }
    return z.object({ link: z.string() }).parse(await response.json())
}

// Makes an API token as `cookie`'s person, on their account page
async function madeToken(
    api: Api,
    cookie: string,
    scopes: AgentScope[] = ["read", "act"]
) {
    const made = await api.client.api.account.tokens.$post(
        { json: { name: "Texting links", scopes, expires_in_days: null } },
        { headers: { cookie } }
    )
    if (made.status !== 200) {
        throw new Error("The test's token wasn't made")
    }
    return await made.json()
}

// A request to the API with an API token, as a script sends one
async function withToken(
    api: Api,
    token: string,
    path: string,
    options: { method: string; body: unknown }
) {
    return await api.api.request(`http://localhost${path}`, {
        method: options.method,
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(options.body)
    })
}

// Claude's token, allowed by `user_id`, and the ID of the connection it's
// from
async function claudeToken(user_id: string) {
    const token = await standInAgentToken({
        user_id,
        resource: "http://localhost/admin/mcp"
    })
    const { connection } = z
        .object({ connection: z.string() })
        .parse(
            JSON.parse(
                Buffer.from(token.split(".")[1] ?? "", "base64url").toString()
            )
        )
    return { token, connection }
}

// Infra with these connections (`connected`, which a test adds to), and the
// ones it was told to end
function connecting() {
    const connected: string[] = []
    const ended: string[] = []
    const infra: Infra = {
        ...standInInfra(),
        agentConnections: async (user_id) => ({
            ok: true,
            data: connected.map((id) => ({
                id,
                user_id,
                client_name: "Claude",
                client_checked: true,
                client_host: "claude.ai",
                scopes: ["read", "act"],
                resource: "http://localhost/admin/mcp",
                last_used_at: new Date(),
                created_at: new Date()
            }))
        }),
        endAgentConnection: async (connection_id) => {
            connected.splice(connected.indexOf(connection_id), 1)
            ended.push(connection_id)
            return { ok: true, data: null }
        }
    }
    return { infra, connected, ended }
}

// The links kept that would still log someone in
async function usableLinks(api: Api) {
    return await api.database
        .select()
        .from(login_links)
        .where(isNull(login_links.cancelled_at))
}

// Opens a link and presses once, as its person does, answering the cookie
// of the session it started
async function opened(api: Api, link: string) {
    const verified = await api.client.api.auth.verify.$post({
        json: { token: new URL(link).hash.slice(1) }
    })
    if (verified.status !== 200) {
        throw new Error(`The link didn't log in: ${verified.status}`)
    }
    return sessionCookie(verified)
}

// Whose session `cookie` is, or null when it's no one's
async function whoIs(api: Api, cookie: string) {
    const answered = await api.client.api.auth.session.$get(
        {},
        { headers: { cookie } }
    )
    const session = await answered.json()
    return "user" in session ? (session.user?.email ?? null) : null
}
