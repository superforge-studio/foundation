import { beforeEach, expect, test, vi } from "vitest"
import type { Access } from "@/backend/auth/access"
import { ACCESS } from "@/backend/auth/app"
import { standInInfra } from "@/backend/infra"
import { testApi } from "@/backend/tests/support/api"
import { logInAs, sessionCookie } from "@/backend/tests/support/login"
import { users } from "@/database/schema"
import { DAY, MINUTE } from "@/utilities/primitives/durations"
import { api_failure } from "@/utilities/schemas/failures"

// A login link one of the team makes for another, to text them
// (../routes.ts): only by whoever may change the team, from a browser, for
// someone on the list whose role does no more than theirs, landing on a page
// of the app's own, once. Who made it, and for whom, is logged; the link
// never is.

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
        for: "grace"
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
