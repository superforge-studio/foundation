import { Hono } from "hono"
import { onTestFinished } from "vitest"
import { z } from "zod"
import { withVariables } from "@/backend"
import { permitted } from "@/backend/auth/logged-in"
import type { ApiEnvironment } from "@/backend/context"
import { requestOrigin, standInAgentToken } from "@/backend/infra"
import type { testApi } from "@/backend/tests/support/api"
import { logInAs, sessionCookie } from "@/backend/tests/support/login"
import { WORKFLOWS } from "@/backend/workflows"
import type { AgentScope } from "@/utilities/schemas/agents"
import { api_failure } from "@/utilities/schemas/failures"
import { defineJob, type Job, type JobOutside } from "../../define"
import { JOBS } from "../../index"
import { notStarted, startJob } from "../../start"

// Jobs only the tests have, since none of the template's reaches people or
// costs anything, and what it takes to ask for one as a person in a
// browser, as Claude or with an API token

type Setup = Awaited<ReturnType<typeof testApi>>

/** What the sample jobs find as they run, which a test can change. */
export type World = {
    /** How many letters are ready to mail */
    letters: number
    /** What a dry run throws, when it's to fail */
    broken: string | null
    /** What a run of `mail-letters` stops with, when it's to fail */
    fails: string | null
    /** The inputs `mail-letters` has run with */
    mailed: unknown[]
}

/** Lists jobs as the app's own while a test runs, and their workflows. */
export function listJobs(jobs: Job[]) {
    JOBS.push(...jobs)
    WORKFLOWS.push(...jobs.map((job) => job.workflow))
    onTestFinished(() => {
        for (const job of jobs) {
            JOBS.splice(JOBS.indexOf(job), 1)
            WORKFLOWS.splice(WORKFLOWS.indexOf(job.workflow), 1)
        }
    })
}

/**
 * The sample jobs, listed while the test runs, and the world they run in:
 * `mail-letters` mails people letters at 73 cents each, or makes a preview
 * of them for nothing; `sum-up-pages` reaches no one and costs a dollar a
 * page; and `job-that-says`, whatever a test has it say.
 */
export function sampleJobs(
    says: () => JobOutside | Promise<JobOutside> = never
) {
    const world: World = {
        letters: 42,
        broken: null,
        fails: null,
        mailed: []
    }
    const mail_letters = defineJob({
        name: "mail-letters",
        description: "Mails the letters that are ready.",
        input: z.object({
            batch: z.string(),
            preview: z.boolean().default(false)
        }),
        plan: async () => {
            if (world.broken !== null) {
                throw new Error(world.broken)
            }
            return {
                summary: `${world.letters} letters would be mailed.`,
                changes: world.letters
            }
        },
        outside: (_database, { preview }) =>
            preview
                ? { reaches_people: false, cost: 0 }
                : { reaches_people: true, cost: world.letters * 0.73 },
        title: ({ batch }) => `Mail the ${batch} letters`,
        run: async (input, context) => {
            if (world.fails !== null) {
                throw new Error(world.fails)
            }
            await context.step("mail", async () => {
                world.mailed.push(input)
                return null
            })
        }
    })
    const sum_up_pages = defineJob({
        name: "sum-up-pages",
        description: "Sums up pages, at a dollar each.",
        input: z.object({ pages: z.number() }),
        plan: async (_database, { pages }) => ({
            summary: `${pages} pages would be summed up.`,
            changes: pages
        }),
        outside: (_database, { pages }) => ({
            reaches_people: false,
            cost: pages
        }),
        run: async () => null
    })
    const job_that_says = defineJob({
        name: "job-that-says",
        description: "Says what the test has it say.",
        input: z.object({}),
        plan: async () => ({ summary: "Something would change.", changes: 1 }),
        outside: says,
        run: async () => null
    })
    const jobs = [mail_letters, sum_up_pages, job_that_says]
    listJobs(jobs)
    return { world, jobs, mail_letters }
}

function never(): JobOutside {
    throw new Error("The test didn't say")
}

/** The headers of a request, however whoever sends it is logged in. */
export type As = Record<string, string>

/** Someone's API token, made in their browser, which may read and act. */
export async function apiToken(
    setup: Setup,
    cookie: string,
    scopes: AgentScope[] = ["read", "act"]
): Promise<As> {
    const made = await setup.client.api.account.tokens.$post(
        { json: { name: "Nightly script", scopes } },
        { headers: { cookie } }
    )
    if (made.status !== 200) {
        throw new Error(`The token wasn't made: ${made.status}`)
    }
    return { Authorization: `Bearer ${(await made.json()).token}` }
}

/** Claude, connected as this person, at the app on `origin`. */
export async function asClaude(
    user_id: string,
    origin = "http://localhost"
): Promise<As> {
    const token = await standInAgentToken({
        user_id,
        resource: `${origin}/admin/mcp`,
        origin,
        scopes: ["read", "act"]
    })
    return { Authorization: `Bearer ${token}` }
}

/** A browser logged in as `slug` with a login link an API token made. */
export async function withMadeLink(
    setup: Setup,
    token: As,
    slug: string
): Promise<As> {
    const made = await setup.client.api.users[":slug"]["login-links"].$post(
        { param: { slug }, json: {} },
        { headers: token }
    )
    if (made.status !== 200) {
        throw new Error(`The login link wasn't made: ${made.status}`)
    }
    const { link } = await made.json()
    const verified = await setup.client.api.auth.verify.$post({
        json: { token: new URL(link).hash.slice(1) }
    })
    return { cookie: sessionCookie(verified) }
}

/** The team's owner, in a browser, with an API token and as Claude. */
export async function owner(setup: Setup) {
    const { id, cookie } = await logInAs(setup, "ada@example.com")
    const browser: As = { cookie }
    return {
        id,
        browser,
        token: await apiToken(setup, cookie),
        claude: await asClaude(id)
    }
}

/** Sends a request to the API as whoever `as` says. */
export async function send(
    setup: Setup,
    as: As,
    method: string,
    path: string,
    body?: unknown
) {
    return await setup.api.request(
        path.startsWith("http") ? path : `http://localhost${path}`,
        {
            method,
            headers: { ...as, "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body)
        }
    )
}

/** Starts a job for real, as whoever `as` says. */
export async function start(
    setup: Setup,
    as: As,
    name: string,
    input: unknown = {}
) {
    return await send(setup, as, "POST", `/api/jobs/${name}`, {
        input,
        dry_run: false
    })
}

/**
 * Starts `job` through a route of an app's own, in another area than
 * `jobs`, `workflows`: what's answered sends that route a request as
 * whoever `as` says.
 */
export function fromAnotherArea(setup: Setup, job: Job, input: unknown) {
    const app = new Hono<ApiEnvironment>()
        .use(withVariables(() => setup.variables))
        .post("/start", permitted("workflows"), async (context) => {
            const started = await startJob(context.var, {
                job,
                input,
                origin: requestOrigin(context.req.url)
            })
            return started.ok
                ? context.json({ run_id: started.data }, 202)
                : notStarted(context, started.error)
        })
    return async (as: As) =>
        await app.request("http://localhost/start", {
            method: "POST",
            headers: as
        })
}

/**
 * What a refusal for a person's approval answered: its link, its request's
 * ID and its words. Fails the test for any other answer.
 */
export async function heldBy(response: Response) {
    const { error } = api_failure.parse(await response.json())
    const { reason, link, request_id, message } = error
    if (
        response.status !== 403 ||
        reason !== "needs-approval" ||
        link === undefined ||
        request_id === undefined
    ) {
        throw new Error(`Not held: ${response.status} ${reason}, ${message}`)
    }
    return { link, request_id, message }
}

/** The numbers the approval page shows now, by their name. */
export async function seenOn(setup: Setup, as: As, request_id: string) {
    const { review } = z
        .object({
            review: z.object({ ready: z.literal(true), seen: z.string() })
        })
        .parse(
            await (
                await send(
                    setup,
                    as,
                    "GET",
                    `/api/jobs/requests/${request_id}/review`
                )
            ).json()
        )
    return review.seen
}

/** Presses Approve, on these numbers. */
export async function approve(
    setup: Setup,
    as: As,
    request_id: string,
    seen: string
) {
    return await send(
        setup,
        as,
        "POST",
        `/api/jobs/requests/${request_id}/approve`,
        { seen }
    )
}

/** A run of `workflow` that failed, as the workflows list it. */
export function failedRun(
    setup: Setup,
    { id, workflow, input }: { id: string; workflow: string; input: unknown }
) {
    setup.runs.set(id, {
        id,
        workflow,
        title: id,
        status: "failed",
        input: JSON.stringify(input),
        error: "The provider didn't answer",
        created_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
        output: null,
        steps: []
    })
}
