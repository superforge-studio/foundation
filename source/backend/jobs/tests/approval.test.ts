import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { z } from "zod"
import type { Access } from "@/backend/auth/access"
import { ACCESS } from "@/backend/auth/app"
import { mcpWith } from "@/backend/mcp"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { enqueueFromScript } from "@/backend/workflows/engine"
import { queueWorkflow } from "@/backend/workflows/queue"
import { job_requests, setting_changes } from "@/database/schema"
import { api_failure } from "@/utilities/schemas/failures"
import { LIVE_SETTINGS } from "@/utilities/settings/live"
import { mostFor, whyApproval } from "../approval"
import { defineJob, type JobOutside, NOTHING_OUTSIDE } from "../define"
import { JOBS } from "../index"
import {
    apiToken,
    approve,
    asClaude,
    failedRun,
    fromAnotherArea,
    heldBy,
    listJobs,
    owner,
    sampleJobs,
    seenOn,
    send,
    start,
    withMadeLink
} from "./support/jobs"

// A job that reaches people, or costs more than the app's limit, starts
// only once a person approves it (README.md, "Approval"), through the whole
// API, on jobs only these tests have (support/jobs.ts) and a database of
// each test's own. That nothing held starts by itself, on DBOS itself, is
// held.test.ts's.

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
    vi.restoreAllMocks()
})

type Setup = Awaited<ReturnType<typeof testApi>>

// A member who may start and approve jobs, as the template ships, whatever
// this app's own roles give them (auth/app.ts)
const MEMBERS_START = {
    team: [],
    roles: { ...ACCESS.roles, member: { jobs: "write" } }
} satisfies Access

// Every run of a job there is, started, retried or queued: none, while
// what was asked waits
async function jobRuns(setup: Setup) {
    const queued = await setup.queued()
    return [
        ...setup.started.map((run) => ({ id: run.id, input: run.input })),
        ...setup.retried.map((id) => ({ id, input: null })),
        ...queued
            .filter((run) => run.workflow.startsWith("job-"))
            .map((run) => ({ id: run.id, input: run.input }))
    ]
}

async function reasonOf(response: Response) {
    return api_failure.parse(await response.json()).error.reason
}

const spends = (cost: JobOutside["cost"]) => ({ reaches_people: false, cost })

describe("which jobs need approval", () => {
    const reaches = (cost: JobOutside["cost"]) => ({
        reaches_people: true,
        cost
    })

    test.each([
        ["nothing outside", NOTHING_OUTSIDE, null],
        ["people, for nothing", reaches(0), "it reaches people"],
        ["people, under the limit", reaches(1), "it reaches people"],
        [
            "people, over the limit",
            reaches(30.66),
            "it reaches people and is expected to cost $30.66, above your $5 limit"
        ],
        ["the limit exactly", spends(5), null],
        [
            "a cent over it",
            spends(5.01),
            "it is expected to cost $5.01, above your $5 limit"
        ],
        [
            "a cost it can't say",
            spends("unknown"),
            "it costs money it can't estimate"
        ],
        [
            "nothing said",
            null,
            "it doesn't say whether it reaches people or what it costs"
        ]
    ])("%s", (_name, outside, why) => {
        expect(whyApproval(outside, 5)).toBe(why)
    })

    test("with a limit of nothing, anything that spends does, and what doesn't still starts", () => {
        expect(whyApproval(spends(0.004), 0)).toBe(
            "it is expected to cost less than $0.01, above your $0 limit"
        )
        expect(whyApproval(NOTHING_OUTSIDE, 0)).toBeNull()
    })

    test("every job there is says, and the template's own do nothing outside", async () => {
        const setup = await testApi()
        const { token } = await owner(setup)
        for (const name of [
            "prune-sessions",
            "find-robot-visits",
            "find-team-visits",
            "repair-late-visits"
        ]) {
            expect((await start(setup, token, name)).status).toBe(202)
        }
        expect(setup.started).toHaveLength(4)
    })

    test("one that declares nothing doesn't typecheck, and needs approval if it gets through", async () => {
        const setup = await testApi()
        const { token } = await owner(setup)
        const undeclared = {
            name: "says-nothing",
            description: "Doesn't say what it does outside the app.",
            input: z.object({}),
            plan: async () => ({ summary: "Something.", changes: 1 }),
            run: async () => null
        }
        listJobs([
            // @ts-expect-error `outside` is required, which is the point
            defineJob(undeclared)
        ])
        const { message } = await heldBy(
            await start(setup, token, "says-nothing")
        )
        expect(message).toContain("doesn't say whether it reaches people")
        expect(await jobRuns(setup)).toEqual([])
    })

    test.each<[string, () => JobOutside]>([
        [
            "its answer throws",
            () => {
                throw new Error("The price list didn't load")
            }
        ],
        [
            "its cost isn't a number",
            () => ({ reaches_people: false, cost: Number.NaN })
        ],
        [
            "its cost is less than nothing",
            () => ({ reaches_people: false, cost: -1 })
        ]
    ])("one that can't say needs it: %s", async (_name, says) => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        const setup = await testApi()
        const { token } = await owner(setup)
        sampleJobs(says)
        await heldBy(await start(setup, token, "job-that-says"))
        expect(await jobRuns(setup)).toEqual([])
    })

    test("the same job starts at once for input that does neither, as a preview does", async () => {
        const setup = await testApi()
        const { token } = await owner(setup)
        sampleJobs()
        const preview = await start(setup, token, "mail-letters", {
            batch: "October",
            preview: true
        })
        expect(preview.status).toBe(202)
        expect(setup.started).toHaveLength(1)
    })
})

describe("the limit", () => {
    const LIMIT = "/api/settings/job_approval_limit"

    test("pays for all that starts by itself, by the job's own sum, and not one more", () => {
        const sums: [string, (count: number) => number][] = [
            ["a price each", (count) => count * 0.002],
            ["cents, in dollars", (count) => (count * 10) / 100],
            ["to the cent", (count) => Math.ceil(count * 0.05) / 100],
            ["and a price to begin", (count) => 1 + count * 0.73]
        ]
        for (const [name, cost_of] of sums) {
            for (let cents = 0; cents <= 1000; cents++) {
                const limit = cents / 100
                const most = mostFor(limit, cost_of)
                const why = (count: number) =>
                    whyApproval(spends(cost_of(count)), limit)
                const said = `${most} at $${limit}, ${name}`
                expect(most === 0 || why(most) === null, said).toBe(true)
                expect(why(most + 1), said).not.toBeNull()
            }
        }
    })

    test("pays for one more, or one fewer, than dividing by the price says", () => {
        const at = (limit: number, price: number) => [
            Math.floor(limit / price),
            mostFor(limit, (count) => count * price)
        ]
        expect(at(5, 0.002)).toEqual([2500, 2500])
        expect(at(4.01, 0.002)).toEqual([2004, 2005])
        expect(at(1.15, 0.002)).toEqual([575, 574])
        // Rounded up to the cent, as a job may, before it's compared
        const to_the_cent = (count: number) =>
            Math.ceil(count * 0.0005 * 100 - 1e-6) / 100
        expect(Math.floor(0.35 / 0.0005)).toBe(699)
        expect(mostFor(0.35, to_the_cent)).toBe(700)
    })

    test("pays for nothing at a limit of nothing, and for any number of what's free", () => {
        expect(mostFor(0, (count) => count * 0.002)).toBe(0)
        expect(mostFor(5, () => Number.NaN)).toBe(0)
        expect(mostFor(5, () => 0)).toBe(Number.MAX_SAFE_INTEGER)
        expect(mostFor(1e300, (count) => count * 0.002)).toBe(
            Number.MAX_SAFE_INTEGER
        )
    })

    test("is $5 until a person changes it, which takes effect at once", async () => {
        const setup = await testApi()
        const { browser, token } = await owner(setup)
        sampleJobs()
        expect(LIVE_SETTINGS.job_approval_limit.default).toBe(5)
        expect(
            (await start(setup, token, "sum-up-pages", { pages: 5 })).status
        ).toBe(202)
        await heldBy(await start(setup, token, "sum-up-pages", { pages: 6 }))

        const raised = await send(setup, browser, "PUT", LIMIT, { value: 20 })
        expect(raised.status).toBe(200)
        expect(
            (await start(setup, token, "sum-up-pages", { pages: 19 })).status
        ).toBe(202)

        const lowered = await send(setup, browser, "PUT", LIMIT, { value: 0 })
        expect(lowered.status).toBe(200)
        await heldBy(await start(setup, token, "sum-up-pages", { pages: 1 }))
    })

    test("lowered in another server process holds here at once too", async () => {
        const setup = await testApi()
        const { id, token } = await owner(setup)
        sampleJobs()
        await setup.database.insert(setting_changes).values({
            key: "job_approval_limit",
            value: 1,
            user_id: id,
            through: "browser"
        })
        await heldBy(await start(setup, token, "sum-up-pages", { pages: 2 }))
    })

    test("is never Claude's, a token's, or a browser's they logged in, to change", async () => {
        const setup = await testApi()
        const { token, claude } = await owner(setup)
        const made_link = await withMadeLink(setup, token, "ada")
        for (const [as, reason] of [
            [token, "browser-only"],
            [claude, "browser-only"],
            [made_link, "email-login-needed"]
        ] as const) {
            const set = await send(setup, as, "PUT", LIMIT, { value: 1000 })
            expect(set.status).toBe(403)
            expect(await reasonOf(set)).toBe(reason)
            const restored = await send(setup, as, "DELETE", LIMIT)
            expect(restored.status).toBe(403)
            expect(await reasonOf(restored)).toBe(reason)
        }
        expect(await setup.database.select().from(setting_changes)).toEqual([])
    })
})

describe("a job that needs approval", () => {
    test("is saved as it was asked, and refused with a full link in a field and in words", async () => {
        const setup = await testApi()
        const { id, token } = await owner(setup)
        sampleJobs()
        const input = { batch: "October" }
        const { link, request_id, message } = await heldBy(
            await start(setup, token, "mail-letters", input)
        )
        expect(link).toBe(`http://localhost/admin/approve/${request_id}`)
        expect(message).toBe(
            `This needs your approval, because it reaches people and is expected to cost $30.66, above your $5 limit. Open this link and click Approve: ${link}`
        )
        const saved = await setup.database.select().from(job_requests)
        expect(saved).toMatchObject([
            {
                id: request_id,
                job: "mail-letters",
                input,
                retry_of: null,
                state: "waiting",
                asked_by: id,
                asked_with: "token",
                run_id: null
            }
        ])
        expect(saved[0]?.credential_id).not.toBeNull()
        expect(await jobRuns(setup)).toEqual([])
    })

    test("has an https link on the address the app was reached at, behind a proxy", async () => {
        const setup = await testApi()
        const { id } = await owner(setup)
        sampleJobs()
        // Railway's proxy hands the server the request as http
        const claude = await asClaude(id, "https://app.example.com")
        const refused = await send(
            setup,
            claude,
            "POST",
            "http://app.example.com/api/jobs/mail-letters",
            { input: { batch: "October" }, dry_run: false }
        )
        const { link, request_id } = await heldBy(refused)
        expect(link).toBe(`https://app.example.com/admin/approve/${request_id}`)
    })

    test("is a person's to approve too when they start it themselves", async () => {
        const setup = await testApi()
        const { id, browser } = await owner(setup)
        sampleJobs()
        await heldBy(
            await start(setup, browser, "mail-letters", { batch: "October" })
        )
        const [saved] = await setup.database.select().from(job_requests)
        expect(saved).toMatchObject({
            asked_by: id,
            asked_with: "session",
            credential_id: null
        })
        expect(await jobRuns(setup)).toEqual([])
    })

    test("answers its dry run to anyone who may start jobs, saying what it costs and that it needs approval", async () => {
        const setup = await testApi()
        const { claude } = await owner(setup)
        sampleJobs()
        const dry_run = await send(
            setup,
            claude,
            "POST",
            "/api/jobs/mail-letters",
            { input: { batch: "October" } }
        )
        expect(dry_run.status).toBe(200)
        expect(await dry_run.json()).toEqual({
            dry_run: true,
            plan: { summary: "42 letters would be mailed.", changes: 42 },
            outside: { reaches_people: true, cost: 42 * 0.73 },
            needs_approval: true
        })
        expect(await setup.database.select().from(job_requests)).toEqual([])
    })

    test("asked for again while it waits is the same request, whoever asks and however it's put", async () => {
        const setup = await testApi({ access: MEMBERS_START })
        const { token, claude, browser } = await owner(setup)
        const grace = await logInAs(setup, "grace@example.com", "member")
        sampleJobs()
        const asked = { batch: "October" }
        const first = await heldBy(
            await start(setup, token, "mail-letters", asked)
        )
        for (const [as, input] of [
            [token, asked],
            [claude, asked],
            [browser, asked],
            [{ cookie: grace.cookie }, asked],
            // A default spelled out asks for the same
            [token, { preview: false, batch: "October" }]
        ] as const) {
            expect(
                (await heldBy(await start(setup, as, "mail-letters", input)))
                    .link
            ).toBe(first.link)
        }
        // Another batch isn't the same
        const other = await heldBy(
            await start(setup, token, "mail-letters", { batch: "November" })
        )
        expect(other.link).not.toBe(first.link)
        expect(await setup.database.select().from(job_requests)).toHaveLength(2)
    })

    test("asked for many times at once is still one request", async () => {
        const setup = await testApi()
        const { token } = await owner(setup)
        sampleJobs()
        const answers = await Promise.all(
            Array.from({ length: 5 }, () =>
                start(setup, token, "mail-letters", { batch: "October" }).then(
                    heldBy
                )
            )
        )
        expect(new Set(answers.map(({ link }) => link)).size).toBe(1)
    })

    test("with text the database can't keep is refused as input that doesn't fit", async () => {
        const setup = await testApi()
        const { token } = await owner(setup)
        sampleJobs()
        const refused = await start(setup, token, "mail-letters", {
            batch: "Oct\u0000ober"
        })
        expect(refused.status).toBe(400)
        expect(await reasonOf(refused)).toBe("invalid")
    })
})

test("every route that can start or retry a job refuses it with a working link to its own request", async () => {
    const setup = await testApi()
    const { token, browser, claude } = await owner(setup)
    const { mail_letters } = sampleJobs()
    failedRun(setup, {
        id: "failed-letters",
        workflow: mail_letters.workflow.name,
        input: { batch: "September" }
    })
    // Every route there is that could change anything, each called for the
    // job, or its run, with what starting one takes
    const paths = new Set(
        setup.api.routes
            .filter(
                ({ method, path }) =>
                    ["POST", "PUT", "PATCH", "DELETE"].includes(method) &&
                    path.startsWith("/api/") &&
                    !path.includes("*")
            )
            .map(({ method, path }) => `${method} ${path}`)
    )
    expect(paths.size).toBeGreaterThan(20)
    const refusing = new Map<string, string>()
    for (const key of paths) {
        const [method = "", path = ""] = key.split(" ")
        const called = path
            .replace(":name", "mail-letters")
            .replace(/:\w+/g, "failed-letters")
        const response = await send(setup, token, method, called, {
            input: { batch: "October" },
            dry_run: false
        })
        const answered = await response.text()
        if (answered.includes('"needs-approval"')) {
            const { error } = api_failure.parse(JSON.parse(answered))
            refusing.set(key, error.link ?? "")
        }
        // Whatever it answered, nothing of the job's started
        expect(await jobRuns(setup), key).toEqual([])
        expect(setup.runs.get("failed-letters")?.status, key).toBe("failed")
    }
    // The two that can, and no other: a route added that starts or retries
    // one belongs here
    expect([...refusing.keys()].sort()).toEqual([
        "POST /api/jobs/:name",
        "POST /api/workflows/runs/:id/retry"
    ])

    // The same two, as Claude and as a person in a browser, get the same
    // links, and each opens the request for exactly what was asked
    const asked = {
        "POST /api/jobs/:name": { batch: "October" },
        "POST /api/workflows/runs/:id/retry": { batch: "September" }
    }
    for (const as of [claude, browser]) {
        const started = await start(setup, as, "mail-letters", {
            batch: "October"
        })
        expect((await heldBy(started)).link).toBe(
            refusing.get("POST /api/jobs/:name")
        )
        const retried = await send(
            setup,
            as,
            "POST",
            "/api/workflows/runs/failed-letters/retry"
        )
        expect((await heldBy(retried)).link).toBe(
            refusing.get("POST /api/workflows/runs/:id/retry")
        )
    }
    for (const [key, input] of Object.entries(asked)) {
        const link = new URL(refusing.get(key) ?? "")
        expect(link.origin).toBe("http://localhost")
        const request_id = /^\/admin\/approve\/([\w-]+)$/.exec(
            link.pathname
        )?.[1]
        const opened = await send(
            setup,
            browser,
            "GET",
            `/api/jobs/requests/${request_id}`
        )
        expect(opened.status).toBe(200)
        expect(await opened.json()).toMatchObject({
            request: {
                job: "mail-letters",
                input,
                state: "waiting",
                link: link.toString()
            }
        })
    }
})

test("nothing but the jobs' own code can start a job or run one again", async () => {
    const setup = await testApi()
    const { mail_letters } = sampleJobs()
    const { workflows } = setup.variables
    await expect(
        workflows.start(mail_letters.workflow, { batch: "October" })
    ).rejects.toThrow("startJob")
    const input = { batch: "October" }
    await expect(
        queueWorkflow(setup.database, mail_letters.workflow, input)
    ).rejects.toThrow("startJob")
    // Refused before it reaches any database, so this address isn't used
    await expect(
        enqueueFromScript("postgres://nowhere.invalid", [
            { workflow: mail_letters.workflow, input, id: "from-a-script" }
        ])
    ).rejects.toThrow("startJob")
    failedRun(setup, {
        id: "failed-letters",
        workflow: mail_letters.workflow.name,
        input
    })
    expect(await workflows.retry("failed-letters")).toEqual({
        ok: false,
        error: "a-job"
    })
    expect(await jobRuns(setup)).toEqual([])
    // And none starts by itself, on an event or a schedule
    for (const { workflow } of JOBS) {
        expect(workflow).toMatchObject({ job: true, on: [], schedule: null })
    }
})

describe("Claude", () => {
    // The app's MCP, as Claude calls it
    async function tool(
        setup: Setup,
        claude: Record<string, string>,
        name: string,
        given: Record<string, unknown>
    ) {
        const response = await mcpWith(setup.api).request(
            "http://localhost/admin/mcp",
            {
                method: "POST",
                headers: {
                    ...claude,
                    "Content-Type": "application/json",
                    Accept: "application/json, text/event-stream"
                },
                body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: 1,
                    method: name === "" ? "initialize" : "tools/call",
                    params:
                        name === ""
                            ? {
                                  protocolVersion: "2025-06-18",
                                  capabilities: {},
                                  clientInfo: { name: "test", version: "1" }
                              }
                            : { name, arguments: given }
                })
            }
        )
        return await response.text()
    }

    test("is told to always give the person the link, by the MCP and by each route", async () => {
        const setup = await testApi()
        const { claude } = await owner(setup)
        const instructions = await tool(setup, claude, "", {})
        expect(instructions).toContain("needs-approval")
        expect(instructions).toContain("always give the person that link")
        const routes = await tool(setup, claude, "list_routes", {})
        const said = routes.split("always give the person that link").length - 1
        expect(said).toBe(2)
        // What only a person may do isn't among what it's shown
        expect(routes).not.toContain("/approve")
        expect(routes).not.toContain("/decline")
    })

    test("gets the link through the MCP too", async () => {
        const setup = await testApi()
        const { claude } = await owner(setup)
        sampleJobs()
        const answered = await tool(setup, claude, "call_api", {
            method: "POST",
            path: "/api/jobs/mail-letters",
            body: { input: { batch: "October" }, dry_run: false }
        })
        const [saved] = await setup.database.select().from(job_requests)
        expect(saved?.asked_with).toBe("agent")
        expect(answered).toContain(
            `Open this link and click Approve: http://localhost/admin/approve/${saved?.id}`
        )
    })
})

describe("approving", () => {
    // A request waiting, and the numbers its page shows
    async function waiting(setup: Setup) {
        const people = await owner(setup)
        const jobs = sampleJobs()
        const { request_id } = await heldBy(
            await start(setup, people.token, "mail-letters", {
                batch: "October"
            })
        )
        return { ...people, ...jobs, request_id }
    }

    test("shows a fresh dry run with its counts and cost, and who asked with what", async () => {
        const setup = await testApi()
        const { browser, request_id, world, id } = await waiting(setup)
        world.letters = 40
        const reviewed = await send(
            setup,
            browser,
            "GET",
            `/api/jobs/requests/${request_id}/review`
        )
        expect(reviewed.status).toBe(200)
        expect(await reviewed.json()).toMatchObject({
            review: {
                ready: true,
                plan: { summary: "40 letters would be mailed.", changes: 40 },
                outside: { reaches_people: true, cost: 40 * 0.73 }
            }
        })
        const request = await send(
            setup,
            browser,
            "GET",
            `/api/jobs/requests/${request_id}`
        )
        expect(await request.json()).toMatchObject({
            request: {
                title: "Mail the October letters",
                asked_by: { id, name: "Ada Example" },
                asked_with: "token",
                token_name: "Nightly script",
                state: "waiting"
            }
        })
    })

    test("starts exactly what was asked, once, however many press it at once", async () => {
        const setup = await testApi({ access: MEMBERS_START })
        const { browser, request_id, id } = await waiting(setup)
        const grace = await logInAs(setup, "grace@example.com", "member")
        const seen = await seenOn(setup, browser, request_id)
        const pressed = await Promise.all([
            approve(setup, browser, request_id, seen),
            approve(setup, browser, request_id, seen),
            approve(setup, { cookie: grace.cookie }, request_id, seen),
            approve(setup, { cookie: grace.cookie }, request_id, seen)
        ])
        expect(pressed.map(({ status }) => status).sort()).toEqual([
            200, 409, 409, 409
        ])
        const later = await approve(setup, browser, request_id, seen)
        expect(await reasonOf(later)).toBe("already-decided")

        const runs = await jobRuns(setup)
        expect(runs).toEqual([
            {
                id: `job-request-${request_id}`,
                input: { batch: "October", preview: false }
            }
        ])
        const [saved] = await setup.database.select().from(job_requests)
        expect(saved).toMatchObject({
            state: "approved",
            run_id: `job-request-${request_id}`
        })
        expect([id, grace.id]).toContain(saved?.decided_by)
    })

    test("on numbers that have changed starts nothing, and asks again with the new ones", async () => {
        const setup = await testApi()
        const { browser, request_id, world } = await waiting(setup)
        const seen = await seenOn(setup, browser, request_id)
        world.letters = 400
        const stale = await approve(setup, browser, request_id, seen)
        expect(stale.status).toBe(409)
        expect(await reasonOf(stale)).toBe("numbers-changed")
        expect(await jobRuns(setup)).toEqual([])

        const fresh = await seenOn(setup, browser, request_id)
        expect(fresh).not.toBe(seen)
        expect((await approve(setup, browser, request_id, fresh)).status).toBe(
            200
        )
        expect(await jobRuns(setup)).toHaveLength(1)
    })

    test("isn't offered when the dry run fails, which says why, and starts nothing", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        const setup = await testApi()
        const { browser, request_id, world } = await waiting(setup)
        const seen = await seenOn(setup, browser, request_id)
        world.broken = "The letters' template is missing"
        const reviewed = await send(
            setup,
            browser,
            "GET",
            `/api/jobs/requests/${request_id}/review`
        )
        expect(await reviewed.json()).toEqual({
            review: {
                ready: false,
                problem: "The letters' template is missing"
            }
        })
        const pressed = await approve(setup, browser, request_id, seen)
        expect(pressed.status).toBe(409)
        expect(await reasonOf(pressed)).toBe("dry-run-failed")
        expect(await jobRuns(setup)).toEqual([])
    })

    test("isn't offered for a job the app no longer has, or input it no longer takes", async () => {
        const setup = await testApi()
        const { browser, request_id, id } = await waiting(setup)
        await setup.database.insert(job_requests).values([
            {
                job: "long-gone",
                input: {},
                asked_by: id,
                asked_with: "session"
            }
        ])
        await setup.database
            .update(job_requests)
            .set({ input: { group: "October" } })
            .where(eq(job_requests.id, request_id))
        const rows = await setup.database.select().from(job_requests)
        expect(rows).toHaveLength(2)
        for (const row of rows) {
            const reviewed = await send(
                setup,
                browser,
                "GET",
                `/api/jobs/requests/${row.id}/review`
            )
            expect(await reviewed.json()).toMatchObject({
                review: { ready: false }
            })
            expect(
                (await approve(setup, browser, row.id, "anything")).status
            ).toBe(409)
        }
        expect(await jobRuns(setup)).toEqual([])
    })

    test("runs a stopped run again, the same one, once", async () => {
        const setup = await testApi()
        const { browser, claude } = await owner(setup)
        const { mail_letters } = sampleJobs()
        failedRun(setup, {
            id: "failed-letters",
            workflow: mail_letters.workflow.name,
            input: { batch: "September", preview: false }
        })
        const { request_id } = await heldBy(
            await send(
                setup,
                claude,
                "POST",
                "/api/workflows/runs/failed-letters/retry"
            )
        )
        const [saved] = await setup.database.select().from(job_requests)
        expect(saved).toMatchObject({
            retry_of: "failed-letters",
            input: { batch: "September", preview: false }
        })
        const seen = await seenOn(setup, browser, request_id)
        const pressed = await Promise.all([
            approve(setup, browser, request_id, seen),
            approve(setup, browser, request_id, seen)
        ])
        expect(pressed.map(({ status }) => status).sort()).toEqual([200, 409])
        expect(setup.retried).toEqual(["failed-letters"])
        expect(setup.started).toEqual([])
    })

    test("a stopped run of a job that does nothing outside runs again as easily as before", async () => {
        const setup = await testApi()
        const { token } = await owner(setup)
        failedRun(setup, {
            id: "failed-prune",
            workflow: "job-prune-sessions",
            input: {}
        })
        const retried = await send(
            setup,
            token,
            "POST",
            "/api/workflows/runs/failed-prune/retry"
        )
        expect(retried.status).toBe(200)
        expect(setup.retried).toEqual(["failed-prune"])
    })

    test("declined, it never starts, and asking again makes a new request", async () => {
        const setup = await testApi()
        const { browser, token, request_id } = await waiting(setup)
        const seen = await seenOn(setup, browser, request_id)
        const path = `/api/jobs/requests/${request_id}/decline`
        expect((await send(setup, browser, "POST", path)).status).toBe(200)
        expect(await reasonOf(await send(setup, browser, "POST", path))).toBe(
            "already-decided"
        )
        expect(
            await reasonOf(await approve(setup, browser, request_id, seen))
        ).toBe("already-decided")
        expect(await jobRuns(setup)).toEqual([])
        const again = await heldBy(
            await start(setup, token, "mail-letters", { batch: "October" })
        )
        expect(again.request_id).not.toBe(request_id)
    })
})

describe("who may", () => {
    test("only a person logged in themselves, whose role may start jobs, approves or declines", async () => {
        const setup = await testApi({
            access: {
                team: [],
                roles: { ...ACCESS.roles, member: { jobs: "read" } }
            }
        })
        const { browser, token, claude } = await owner(setup)
        const grace = await logInAs(setup, "grace@example.com", "member")
        const made_link = await withMadeLink(setup, token, "ada")
        sampleJobs()
        const { request_id } = await heldBy(
            await start(setup, token, "mail-letters", { batch: "October" })
        )
        const seen = await seenOn(setup, browser, request_id)
        const path = `/api/jobs/requests/${request_id}`
        for (const [as, reason] of [
            [{}, "logged-out"],
            [token, "browser-only"],
            [claude, "browser-only"],
            [made_link, "email-login-needed"],
            [{ cookie: grace.cookie }, "not-permitted"]
        ] as const) {
            const approved = await approve(setup, as, request_id, seen)
            expect(await reasonOf(approved)).toBe(reason)
            const declined = await send(setup, as, "POST", `${path}/decline`)
            expect(await reasonOf(declined)).toBe(reason)
            const reviewed = await send(setup, as, "GET", `${path}/review`)
            expect(await reasonOf(reviewed)).toBe(reason)
        }
        const [saved] = await setup.database.select().from(job_requests)
        expect(saved?.state).toBe("waiting")
        expect(await jobRuns(setup)).toEqual([])
    })

    test("whoever asked reads what came of it, and nobody without permission reads others'", async () => {
        // Members may not see the jobs here, and may use a page of the app's
        // own, in another area, that starts one
        const setup = await testApi({
            access: {
                team: [],
                roles: { ...ACCESS.roles, member: { workflows: "write" } }
            }
        })
        const { browser, token } = await owner(setup)
        const grace = await logInAs(setup, "grace@example.com", "member")
        const olu = await logInAs(setup, "olu@example.com", "member")
        const graces = await apiToken(setup, grace.cookie)
        const { mail_letters } = sampleJobs()
        const mail = fromAnotherArea(setup, mail_letters, { batch: "October" })
        const { request_id } = await heldBy(await mail(graces))
        const path = `/api/jobs/requests/${request_id}`
        const read = async (as: Record<string, string>) =>
            (await send(setup, as, "GET", path)).status
        expect(await read(graces)).toBe(200)
        expect(await read({ cookie: olu.cookie })).toBe(404)
        expect(await read({})).toBe(401)
        expect(
            (
                await send(
                    setup,
                    { cookie: olu.cookie },
                    "GET",
                    "/api/jobs/requests"
                )
            ).status
        ).toBe(403)
        // Until they ask for the same themselves
        await heldBy(await mail({ cookie: olu.cookie }))
        expect(await read({ cookie: olu.cookie })).toBe(200)

        const seen = await seenOn(setup, browser, request_id)
        await approve(setup, browser, request_id, seen)
        const run_id = `job-request-${request_id}`
        failedRun(setup, {
            id: run_id,
            workflow: mail_letters.workflow.name,
            input: { batch: "October" }
        })
        expect(
            await (await send(setup, graces, "GET", path)).json()
        ).toMatchObject({
            request: {
                state: "approved",
                decided_by: { name: "Ada Example" },
                run: { id: run_id, status: "failed" }
            }
        })
        expect(await read(token)).toBe(200)
    })

    test("those waiting are listed, newest first, for a page that lists them", async () => {
        const setup = await testApi()
        const { browser, token } = await owner(setup)
        sampleJobs()
        const asked: string[] = []
        for (const batch of ["October", "November", "December"]) {
            const { request_id } = await heldBy(
                await start(setup, token, "mail-letters", { batch })
            )
            asked.unshift(request_id)
        }
        const [newest = "", ...rest] = asked
        await send(
            setup,
            browser,
            "POST",
            `/api/jobs/requests/${newest}/decline`
        )
        const listed = z.object({
            requests: z.array(z.object({ id: z.string(), link: z.string() }))
        })
        const list = async (query = "") =>
            listed.parse(
                await (
                    await send(
                        setup,
                        token,
                        "GET",
                        `/api/jobs/requests${query}`
                    )
                ).json()
            ).requests
        expect((await list()).map(({ id }) => id)).toEqual(rest)
        expect((await list("?state=declined")).map(({ id }) => id)).toEqual([
            newest
        ])
    })
})

describe("what waits goes on waiting", () => {
    test("when the limit is raised, even when it's asked for again", async () => {
        const setup = await testApi()
        const { browser, token } = await owner(setup)
        sampleJobs()
        const pages = { pages: 100 }
        const first = await heldBy(
            await start(setup, token, "sum-up-pages", pages)
        )
        const raised = await send(
            setup,
            browser,
            "PUT",
            "/api/settings/job_approval_limit",
            { value: 1000 }
        )
        expect(raised.status).toBe(200)
        expect(await jobRuns(setup)).toEqual([])
        const again = await heldBy(
            await start(setup, token, "sum-up-pages", pages)
        )
        expect(again.link).toBe(first.link)
        expect(await jobRuns(setup)).toEqual([])
    })

    test("however old it gets, until a person approves it", async () => {
        const setup = await testApi()
        const { browser, token } = await owner(setup)
        sampleJobs()
        const { request_id } = await heldBy(
            await start(setup, token, "mail-letters", { batch: "October" })
        )
        await setup.database
            .update(job_requests)
            .set({ asked_at: new Date("2020-01-01") })
        const again = await heldBy(
            await start(setup, token, "mail-letters", { batch: "October" })
        )
        expect(again.request_id).toBe(request_id)
        expect(await jobRuns(setup)).toEqual([])
        const seen = await seenOn(setup, browser, request_id)
        expect((await approve(setup, browser, request_id, seen)).status).toBe(
            200
        )
        expect(await jobRuns(setup)).toHaveLength(1)
    })
})
