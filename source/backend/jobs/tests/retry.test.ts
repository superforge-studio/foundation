import { Hono } from "hono"
import { beforeEach, expect, test, vi } from "vitest"
import { withVariables } from "@/backend"
import type { Access } from "@/backend/auth/access"
import { ACCESS } from "@/backend/auth/app"
import { permitted } from "@/backend/auth/logged-in"
import type { ApiEnvironment } from "@/backend/context"
import { requestOrigin, standInAgentToken } from "@/backend/infra"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { listenToLogs } from "@/backend/tests/support/logs"
import { notRetried } from "@/backend/workflows/routes"
import { job_requests } from "@/database/schema"
import type { Grant } from "@/utilities/permissions"
import { api_failure } from "@/utilities/schemas/failures"
import { retryRun } from "../retry"
import {
    type As,
    apiToken,
    asClaude,
    failedRun,
    heldBy,
    owner,
    sampleJobs,
    send,
    start
} from "./support/jobs"

// Who may run a stopped job again (../retry.ts): only someone who could
// start it, whichever way they ask and whichever route they ask through.
// What needs a person's approval is approval.test.ts's.

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
})

type Setup = Awaited<ReturnType<typeof testApi>>

// The app with members given this, and each way one of them, Grace, asks
async function withMembers(member: Grant) {
    const access: Access = { team: [], roles: { ...ACCESS.roles, member } }
    const setup = await testApi({ access })
    const { id, cookie } = await logInAs(setup, "grace@example.com", "member")
    const browser: As = { cookie }
    const ways: [string, As][] = [
        ["a browser", browser],
        ["Claude", await asClaude(id)],
        ["an API token", await apiToken(setup, cookie)]
    ]
    return { setup, browser, ways }
}

// Two stopped jobs' runs, one of which needs approval, and one that's no job's
function stoppedRuns(setup: Setup) {
    const { mail_letters } = sampleJobs()
    failedRun(setup, {
        id: "failed-prune",
        workflow: "job-prune-sessions",
        input: {}
    })
    failedRun(setup, {
        id: "failed-letters",
        workflow: mail_letters.workflow.name,
        input: { batch: "October" }
    })
    failedRun(setup, {
        id: "failed-telling",
        workflow: "tell-team-of-new-member",
        input: {}
    })
}

async function retry(setup: Setup, as: As, id: string) {
    return await send(setup, as, "POST", `/api/workflows/runs/${id}/retry`)
}

test("a role that only reads the jobs is refused as starting that job is, and nothing runs or is saved", async () => {
    const { setup, ways } = await withMembers({
        workflows: "write",
        jobs: "read"
    })
    stoppedRuns(setup)
    const logs = listenToLogs()
    for (const [way, as] of ways) {
        for (const [job, input, run] of [
            ["prune-sessions", {}, "failed-prune"],
            ["mail-letters", { batch: "October" }, "failed-letters"]
        ] as const) {
            const started = await start(setup, as, job, input)
            const retried = await retry(setup, as, run)
            expect(retried.status, way).toBe(403)
            expect(retried.status, way).toBe(started.status)
            const { error } = api_failure.parse(await retried.json())
            expect(error, way).toEqual({
                reason: "not-permitted",
                message: "As a member, you can't change jobs here",
                area: "jobs",
                level: "write"
            })
            expect(await started.json(), way).toEqual({ error })
            expect(setup.runs.get(run)?.status, way).toBe("failed")
        }
    }
    expect(setup.retried).toEqual([])
    expect(setup.started).toEqual([])
    expect(await setup.database.select().from(job_requests)).toEqual([])

    // Each start's refusal, then its retry's: the same line but for which
    // request it was
    const lines = logs.lines("A request was refused")
    expect(lines).toHaveLength(ways.length * 4)
    const bare = lines.map(({ path: _path, time: _time, ...line }) => line)
    for (let each = 0; each < bare.length; each += 2) {
        expect(bare[each]).toMatchObject({
            user_email: "grace@example.com",
            reason: "not-permitted"
        })
        expect(bare[each + 1]).toEqual(bare[each])
    }
})

test("nor does it join a request someone else is waiting on", async () => {
    const { setup, browser } = await withMembers({
        workflows: "write",
        jobs: "read"
    })
    const ada = await owner(setup)
    stoppedRuns(setup)
    await heldBy(await retry(setup, ada.browser, "failed-letters"))
    const saved = await setup.database.select().from(job_requests)
    expect(saved).toHaveLength(1)

    const refused = await retry(setup, browser, "failed-letters")
    expect(refused.status).toBe(403)
    expect(await refused.text()).not.toContain("/admin/approve/")
    expect(await setup.database.select().from(job_requests)).toEqual(saved)
})

test("a role that may start jobs runs one again, and is given the link of one that needs approval", async () => {
    const { setup, ways } = await withMembers({
        workflows: "write",
        jobs: "write"
    })
    stoppedRuns(setup)
    for (const [way, as] of ways) {
        failedRun(setup, {
            id: "failed-prune",
            workflow: "job-prune-sessions",
            input: {}
        })
        const retried = await retry(setup, as, "failed-prune")
        expect(retried.status, way).toBe(200)
        await heldBy(await retry(setup, as, "failed-letters"))
    }
    expect(setup.retried).toEqual(ways.map(() => "failed-prune"))
    expect(await setup.database.select().from(job_requests)).toHaveLength(1)
})

test("a run that isn't a job's runs again whatever the role may do with jobs", async () => {
    for (const jobs of ["none", "read"] as const) {
        const { setup, ways } = await withMembers({ workflows: "write", jobs })
        for (const [way, as] of ways) {
            failedRun(setup, {
                id: "failed-telling",
                workflow: "tell-team-of-new-member",
                input: {}
            })
            const retried = await retry(setup, as, "failed-telling")
            expect(retried.status, `${way}, jobs: ${jobs}`).toBe(200)
        }
        expect(setup.retried).toHaveLength(ways.length)
    }
})

test("a route of the app's own is held to it too, and so is a token that may only read", async () => {
    const { setup, browser } = await withMembers({
        workflows: "write",
        jobs: "read"
    })
    const ada = await owner(setup)
    const cookie = ada.browser.cookie ?? ""
    stoppedRuns(setup)
    // In another area, and open to a token that may only read
    const app = new Hono<ApiEnvironment>()
        .use(withVariables(() => setup.variables))
        .post("/again/:id", permitted("workflows", "read"), async (context) => {
            const retried = await retryRun(context.var, {
                id: context.req.param("id"),
                origin: requestOrigin(context.req.url)
            })
            return retried.ok
                ? context.json({ retried: true })
                : notRetried(context, retried.error)
        })
    const again = async (as: As, id: string) =>
        await app.request(`http://localhost/again/${id}`, {
            method: "POST",
            headers: as
        })

    const reading: As = {
        Authorization: `Bearer ${await standInAgentToken({
            user_id: ada.id,
            resource: "http://localhost/admin/mcp",
            origin: "http://localhost",
            scopes: ["read"]
        })}`
    }
    for (const [as, reason] of [
        [browser, "not-permitted"],
        [await apiToken(setup, cookie, ["read"]), "read-only"],
        [reading, "read-only"]
    ] as const) {
        const refused = await again(as, "failed-prune")
        expect(refused.status).toBe(403)
        const answered = await refused.json()
        expect(api_failure.parse(answered).error.reason).toBe(reason)
        // Word for word what starting it answers
        const started = await start(setup, as, "prune-sessions")
        expect(started.status).toBe(403)
        expect(await started.json()).toEqual(answered)
    }
    expect(setup.retried).toEqual([])
    expect(await setup.database.select().from(job_requests)).toEqual([])

    // A run that isn't a job's is the route's own to let through
    expect((await again(browser, "failed-telling")).status).toBe(200)
    // And the owner may start jobs, so the job's run goes again
    expect((await again(ada.token, "failed-prune")).status).toBe(200)
    expect(setup.retried).toEqual(["failed-telling", "failed-prune"])
})

test("a run a person approved is asked about again, even once its cost would need nobody", async () => {
    const setup = await testApi()
    const { token } = await owner(setup)
    sampleJobs()
    // Three dollars, under the limit now, of the same job: one that was
    // approved, as its ID says, one asked for again and declined, and one
    // nobody was ever asked about
    const held = [`job-request-${crypto.randomUUID()}`, "asked-again"]
    for (const id of [...held, "never-held"]) {
        failedRun(setup, {
            id,
            workflow: "job-sum-up-pages",
            input: { pages: 3 }
        })
    }
    await setup.database.insert(job_requests).values({
        job: "sum-up-pages",
        input: { pages: 3 },
        retry_of: "asked-again",
        state: "declined",
        asked_with: "token"
    })
    for (const id of held) {
        await heldBy(await retry(setup, token, id))
    }
    expect((await retry(setup, token, "never-held")).status).toBe(200)
    expect(setup.retried).toEqual(["never-held"])
})
