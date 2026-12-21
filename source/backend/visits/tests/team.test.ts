import { asc, eq } from "drizzle-orm"
import { beforeEach, expect, test, vi } from "vitest"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { analytics_visits } from "@/database/schema"
import { HOUR } from "@/utilities/primitives/durations"
import type { VisitorMode } from "@/utilities/visitors"
import { findTeamVisits, markTeamBrowsersVisits } from "../jobs"

// A browser one of the team logs in on is the team's for good, through the
// whole API: what it did as a visitor before they logged in, and what it
// does logged out after, is kept as the team's, which every report leaves
// out, and the job marks the visits kept before it was

const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"

const ADAS_PHONE = "2f1c8e64-7b5a-4f2e-9c3d-8a6b1e0f4d27"
const SOMEONE_ELSES = "9d0c2c1e-55a1-4c1a-8f0e-0a7d5f1b2c3d"

// 400 days, in seconds: the longest Chrome keeps a cookie
const LIFETIME = 34_560_000

beforeEach(() => {
    // Each login is logged
    vi.spyOn(console, "info").mockImplementation(() => {})
})

async function setup(visitor_mode: VisitorMode = "remember") {
    return await testApi({ visitor_mode })
}

type Api = Awaited<ReturnType<typeof setup>>

// Posts a batch of one view of `path`, `ago` before now, as a page does
// from a phone, with `cookie`
async function post(api: Api, cookie: string, path = "/", ago = 0) {
    const now = Date.now()
    return await api.client.api.visits.$post(
        {
            json: {
                sent_at: now,
                events: [{ name: "view", at: now - ago, path, properties: {} }]
            }
        },
        {
            headers: {
                cookie,
                "User-Agent": IPHONE,
                "X-Real-IP": "203.0.113.9"
            }
        }
    )
}

// Each visit's landing page and whether it's the team's, oldest first
async function visits(api: Api) {
    return await api.database
        .select({
            visitor_id: analytics_visits.visitor_id,
            landing_path: analytics_visits.landing_path,
            team: analytics_visits.team
        })
        .from(analytics_visits)
        .orderBy(asc(analytics_visits.started_at))
}

// The `visitor_team` cookie's Set-Cookie line, if a response set it
function teamCookie(response: Response) {
    return response.headers
        .getSetCookie()
        .find((line) => line.startsWith("visitor_team="))
}

// Logs Ada in on a browser whose cookies are `cookie`, as the login page
// does, answering her session's cookie and the response's `visitor_team`
async function logInOn(api: Api, cookie: string) {
    const { cookie: session } = await logInAs(api, "ada@example.com")
    // The test's login sends no cookies: log in again from this browser,
    // as the login page posts the code
    const started = await api.client.api.auth.start.$post({
        json: { email: "ada@example.com" }
    })
    if (started.status !== 200) {
        throw new Error("The login didn't start")
    }
    const { development } = await started.json()
    if (development === null) {
        throw new Error("The stand-in answers the code")
    }
    const verified = await api.client.api.auth.verify.$post(
        { json: { email: "ada@example.com", code: development.code } },
        { headers: { cookie, "User-Agent": IPHONE } }
    )
    expect(verified.status).toBe(200)
    return { session, team: teamCookie(verified) }
}

test("logging in marks the browser the team's for good, in a lasting cookie no script reads, saying nothing of who", async () => {
    const api = await setup()
    const { team } = await logInOn(api, `visitor=${ADAS_PHONE}`)
    expect(team).toMatch(/^visitor_team=team;/)
    expect(team).toMatch(new RegExp(`; Max-Age=${LIFETIME}`))
    expect(team).toMatch(/; HttpOnly/)
    expect(team).toMatch(/; SameSite=Lax/)
    expect(team).not.toContain("ada")
})

test("what a browser did as a visitor before one of the team logged in on it is the team's once they do", async () => {
    const api = await setup()
    await post(api, `visitor=${ADAS_PHONE}`, "/pricing", 2 * HOUR)
    await post(api, `visitor=${SOMEONE_ELSES}`, "/pricing", 2 * HOUR)
    expect((await visits(api)).map((visit) => visit.team)).toEqual([
        false,
        false
    ])

    await logInOn(api, `visitor=${ADAS_PHONE}`)

    expect(await visits(api)).toEqual(
        expect.arrayContaining([
            { visitor_id: ADAS_PHONE, landing_path: "/pricing", team: true },
            {
                visitor_id: SOMEONE_ELSES,
                landing_path: "/pricing",
                team: false
            }
        ])
    )
})

test("a browser the team logged in on stays theirs once they log out, and the cookie is renewed with its visits", async () => {
    const api = await setup()
    const { session } = await logInOn(api, `visitor=${ADAS_PHONE}`)
    const logged_out = await api.client.api.auth.logout.$post(
        {},
        { headers: { cookie: session } }
    )
    expect(logged_out.headers.getSetCookie().map(cookieName)).not.toContain(
        "visitor_team"
    )

    const after = await post(
        api,
        `visitor=${ADAS_PHONE}; visitor_team=team`,
        "/contact"
    )
    expect(teamCookie(after)).toMatch(/^visitor_team=team;/)
    const someone = await post(api, `visitor=${SOMEONE_ELSES}`, "/contact")
    expect(teamCookie(someone)).toBeUndefined()

    expect(await visits(api)).toEqual(
        expect.arrayContaining([
            { visitor_id: ADAS_PHONE, landing_path: "/contact", team: true },
            {
                visitor_id: SOMEONE_ELSES,
                landing_path: "/contact",
                team: false
            }
        ])
    )
})

test("a remembered browser one of the team was logged in on before is theirs without the cookie, and gets it", async () => {
    const api = await setup()
    const ada = await logInAs(api, "ada@example.com")
    await post(api, `${ada.cookie}; visitor=${ADAS_PHONE}`, "/admin", 2 * HOUR)

    // Logged out, on a browser that has no `visitor_team` yet
    const after = await post(api, `visitor=${ADAS_PHONE}`, "/pricing")
    expect(teamCookie(after)).toMatch(/^visitor_team=team;/)
    expect((await visits(api)).map((visit) => visit.team)).toEqual([true, true])
})

test("a browser the site doesn't remember has its day's visits marked the team's by its first batch logged in", async () => {
    const api = await setup("never")
    await post(api, "", "/pricing", 2 * HOUR)
    const ada = await logInAs(api, "ada@example.com")
    const logged_in = await post(api, ada.cookie, "/admin")
    expect(teamCookie(logged_in)).toMatch(/^visitor_team=team;/)
    expect((await visits(api)).map((visit) => visit.team)).toEqual([true, true])
})

test("the job marks the visits of browsers the team was logged in on, kept before they stayed the team's, and its dry run says how many", async () => {
    const api = await setup()
    const ada = await logInAs(api, "ada@example.com")
    await post(api, `visitor=${ADAS_PHONE}`, "/pricing", 3 * HOUR)
    await post(api, `${ada.cookie}; visitor=${ADAS_PHONE}`, "/admin", 2 * HOUR)
    await post(api, `visitor=${ADAS_PHONE}`, "/contact", HOUR)
    await post(api, `visitor=${SOMEONE_ELSES}`, "/pricing", HOUR)
    // As kept before: only the visit she was logged in on is the team's
    await api.database.update(analytics_visits).set({ team: false })
    await api.database
        .update(analytics_visits)
        .set({ team: true })
        .where(eq(analytics_visits.landing_path, "/admin"))

    const prepared = findTeamVisits.prepare({})
    if (!prepared.ok) {
        throw new Error("The job's input was refused")
    }
    expect(await prepared.data.plan(api.database)).toEqual({
        summary:
            "2 visits of 1 browser the team was logged in on would be marked the team's.",
        changes: 2
    })
    expect(await markTeamBrowsersVisits(api.database)).toEqual({ marked: 2 })
    expect(await markTeamBrowsersVisits(api.database)).toEqual({ marked: 0 })
    expect(
        (await visits(api)).map(({ landing_path, team }) => [
            landing_path,
            team
        ])
    ).toEqual(
        expect.arrayContaining([
            ["/pricing", true],
            ["/admin", true],
            ["/contact", true],
            ["/pricing", false]
        ])
    )
})

// A cookie's name, from its Set-Cookie line
function cookieName(line: string) {
    return line.slice(0, line.indexOf("="))
}

test("a test link marks only this browser, with no login", async () => {
    const api = await setup()
    await post(api, `visitor=${ADAS_PHONE}`, "/", 2 * HOUR)
    await post(api, `visitor=${SOMEONE_ELSES}`)
    const response = await api.client.api.visits.exclude.$post(
        {},
        { headers: { cookie: `visitor=${ADAS_PHONE}` } }
    )
    expect(await response.json()).toEqual({ established: false })
    expect(teamCookie(response)).toContain("visitor_team=team")
    expect(response.headers.get("set-cookie")).not.toContain("session=")
    expect((await visits(api)).map((v) => v.team)).toEqual([true, false])
    const again = await api.client.api.visits.exclude.$post(
        {},
        { headers: { cookie: "visitor_team=team" } }
    )
    expect(await again.json()).toEqual({ established: true })
})
