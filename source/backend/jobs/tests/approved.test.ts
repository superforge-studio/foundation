import { setTimeout as sleep } from "node:timers/promises"
import { eq, sql } from "drizzle-orm"
import { beforeAll, beforeEach, expect, test, vi } from "vitest"
import { z } from "zod"
import { testApi } from "@/backend/tests/support/api"
import { StopRun } from "@/backend/workflows/define"
import { dbosWorkflows, stopWorkflows } from "@/backend/workflows/engine"
import { workflowsProcess } from "@/backend/workflows/process"
import type { Database } from "@/database"
import { job_requests } from "@/database/schema"
import { approvalOf } from "../approved"
import {
    defineJob,
    type JobContext,
    type JobOutside,
    NOTHING_OUTSIDE
} from "../define"
import { jobsEngine } from "./support/engine"
import {
    type As,
    approve,
    heldBy,
    listJobs,
    owner,
    send,
    start
} from "./support/jobs"

// What a person approves is what runs, on DBOS itself, in real time: a job
// that finds something else by the time it starts stops before it does
// anything, each step can ask what was approved, and one that stopped part
// way is asked about each time it's run again, since it goes on with what
// it picked, whatever it would pick now. DBOS is one per process, so this
// file has a worker of its own (vitest.config.ts, `ISOLATED`).

const { database, run, until } = jobsEngine()

beforeAll(async () => {
    await database.execute(
        sql`create table letters (id int primary key, ready_at timestamptz not null default now(), picked boolean not null default false)`
    )
})

beforeEach(async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "error").mockImplementation(() => {})
    await stopWorkflows()
    await database.execute(sql`truncate letters`)
})

async function ready(...ids: number[]) {
    for (const id of ids) {
        await database.execute(sql`insert into letters (id) values (${id})`)
    }
}

async function countReady(from: Database) {
    const { rows } = await from.execute(
        sql`select count(*)::int as count from letters where not picked`
    )
    return z.array(z.object({ count: z.number() })).parse(rows)[0]?.count ?? 0
}

// The letters ready now, picked, so no other run mails them: those ready by
// `by`, `most` at most, when they're given
async function pick(
    from: Database,
    { by, most }: { by?: Date; most?: number } = {}
) {
    const { rows } = await from.execute(
        sql`update letters set picked = true where id in (select id from letters where not picked and ready_at <= ${(by ?? new Date("9999-01-01")).toISOString()}::timestamptz order by id limit ${most ?? 1000}) returning id`
    )
    return z
        .array(z.object({ id: z.number() }))
        .parse(rows)
        .map(({ id }) => id)
        .sort()
}

type Letters = {
    fails: string | null
    /** Whether mailing never answers, as a process stopped then leaves it */
    hangs: boolean
    mailed: number[][]
}

// A job that mails the letters that are ready, by someone who gave no
// thought to what was approved: it picks its own as it starts, and says it
// reaches people only while some are ready
function careless(world: Letters) {
    return defineJob({
        name: "mail-the-ready",
        description: "Mails the letters that are ready.",
        input: z.object({}),
        plan: async (from) => {
            const count = await countReady(from)
            return { summary: `${count} letters.`, changes: count }
        },
        outside: async (from): Promise<JobOutside> =>
            (await countReady(from)) === 0
                ? NOTHING_OUTSIDE
                : { reaches_people: true, cost: 0 },
        run: (_input, context) => mailThem(world, context)
    })
}

// Picks what's ready in one step, and mails it in the next
async function mailThem(
    world: Letters,
    { step }: Pick<JobContext, "step">,
    picking: () => Promise<number[]> = () => pick(database)
) {
    const ids = z.array(z.number()).parse(await step("pick", picking))
    if (world.fails !== null) {
        throw new Error(world.fails)
    }
    await step("mail", async () => {
        world.mailed.push(ids)
        if (world.hangs) {
            await new Promise(() => {})
        }
        return null
    })
}

type Setup = Awaited<ReturnType<typeof testApi>>

// What the approval page shows
async function pageOf(setup: Setup, browser: As, request_id: string) {
    const answered = await send(
        setup,
        browser,
        "GET",
        `/api/jobs/requests/${request_id}/review`
    )
    return z
        .object({
            review: z.object({
                ready: z.literal(true),
                plan: z.object({ changes: z.number() }),
                why: z.string().nullable(),
                stopped: z.string().nullable(),
                seen: z.string()
            })
        })
        .parse(await answered.json()).review
}

// Presses Approve on what the page shows, and answers the run's ID
async function approved(setup: Setup, browser: As, request_id: string) {
    const { seen } = await pageOf(setup, browser, request_id)
    const pressed = await approve(setup, browser, request_id, seen)
    expect(pressed.status).toBe(200)
    return z.object({ run_id: z.string() }).parse(await pressed.json()).run_id
}

async function again(setup: Setup, as: As, run_id: string) {
    return await send(setup, as, "POST", `/api/workflows/runs/${run_id}/retry`)
}

async function withLetters() {
    const setup = await testApi({ database, workflows: dbosWorkflows })
    const world: Letters = { fails: null, hangs: false, mailed: [] }
    const { browser, token } = await owner(setup)
    return { setup, world, browser, token }
}

const LONG = { timeout: 60_000 }

test(
    "approved for one letter, it mails none once there are five, until that's approved",
    LONG,
    async () => {
        const { setup, world, browser, token } = await withLetters()
        const job = careless(world)
        listJobs([job])
        await run([job])
        await stopWorkflows()

        await ready(1)
        const { request_id } = await heldBy(await start(setup, token, job.name))
        const run_id = await approved(setup, browser, request_id)
        await ready(2, 3, 4, 5)
        await run([job])
        const stopped = await until(run_id, "failed")
        expect(world.mailed).toEqual([])
        expect(stopped?.error).toContain("“1 letters.”")
        // DBOS's own mark for a run made before the check isn't a step anyone
        // has to read about
        expect(stopped?.steps.map(({ name }) => name)).toEqual([
            "check-approval"
        ])

        // Whoever approved it is told so on its page
        const answered = await send(
            setup,
            browser,
            "GET",
            `/api/jobs/requests/${request_id}`
        )
        expect(await answered.json()).toMatchObject({
            request: { run: { status: "failed", stopped_at_check: "changed" } }
        })

        // Nothing was done, so the page's numbers are what it would do
        const asked = await heldBy(await again(setup, token, run_id))
        expect(await pageOf(setup, browser, asked.request_id)).toMatchObject({
            plan: { changes: 5 },
            stopped: "nothing-done"
        })
        expect(await approved(setup, browser, asked.request_id)).toBe(run_id)
        await until(run_id, "succeeded")
        expect(world.mailed).toEqual([[1, 2, 3, 4, 5]])
    }
)

test(
    "one whose check can't be made stops too, and isn't said to have changed",
    LONG,
    async () => {
        const { setup, world, browser, token } = await withLetters()
        let unreachable = false
        const job = defineJob({
            name: "mail-through-a-printer",
            description: "Mails the letters that are ready.",
            input: z.object({}),
            plan: async (from) => {
                const count = await countReady(from)
                return { summary: `${count} letters.`, changes: count }
            },
            outside: () => {
                if (unreachable) {
                    // At once, where a database that's down takes 21 minutes
                    throw new StopRun("The printer can't be reached")
                }
                return { reaches_people: true, cost: 0 }
            },
            run: (_input, context) => mailThem(world, context)
        })
        listJobs([job])
        await run([job])
        await stopWorkflows()

        await ready(1, 2)
        const { request_id } = await heldBy(await start(setup, token, job.name))
        const run_id = await approved(setup, browser, request_id)
        unreachable = true
        await run([job])
        const stopped = await until(run_id, "failed")
        expect(world.mailed).toEqual([])
        expect(stopped?.error).toBe("The printer can't be reached")
        const answered = await send(
            setup,
            browser,
            "GET",
            `/api/jobs/requests/${request_id}`
        )
        expect(await answered.json()).toMatchObject({
            request: {
                run: { status: "failed", stopped_at_check: "not-checked" }
            }
        })

        // It did nothing either way, so it starts from the beginning
        unreachable = false
        const asked = await heldBy(await again(setup, token, run_id))
        expect(await pageOf(setup, browser, asked.request_id)).toMatchObject({
            plan: { changes: 2 },
            stopped: "nothing-done"
        })
        await approved(setup, browser, asked.request_id)
        await until(run_id, "succeeded")
        expect(world.mailed).toEqual([[1, 2]])
    }
)

test(
    "one that stopped in its first step has nothing to carry on with, and isn't said to have done nothing",
    LONG,
    async () => {
        const { setup, browser, token } = await withLetters()
        const mailed: number[] = []
        let jammed = true
        const job = defineJob({
            name: "mail-in-one-step",
            description: "Mails the letters that are ready, in one step.",
            input: z.object({}),
            plan: async (from) => {
                const count = await countReady(from)
                return { summary: `${count} letters.`, changes: count }
            },
            outside: () => ({ reaches_people: true, cost: 0 }),
            run: async (_input, context) =>
                await context.step("mail", async () => {
                    for (const id of [1, 2, 3]) {
                        if (id === 2 && jammed) {
                            throw new StopRun("The printer jammed")
                        }
                        mailed.push(...(await pick(database, { most: 1 })))
                    }
                    return null
                })
        })
        listJobs([job])
        await run([job])

        await ready(1, 2, 3)
        const { request_id } = await heldBy(await start(setup, token, job.name))
        const run_id = await approved(setup, browser, request_id)
        await until(run_id, "failed")
        expect(mailed).toEqual([1])

        jammed = false
        const asked = await heldBy(await again(setup, token, run_id))
        expect(await pageOf(setup, browser, asked.request_id)).toMatchObject({
            plan: { changes: 2 },
            stopped: "nothing-finished"
        })
        await approved(setup, browser, asked.request_id)
        await until(run_id, "succeeded")
        expect(mailed).toEqual([1, 2, 3])
    }
)

test(
    "started with nobody asked, since it would reach no one, it stops once it would",
    LONG,
    async () => {
        const { setup, world, browser, token } = await withLetters()
        const job = careless(world)
        listJobs([job])
        await run([job])
        await stopWorkflows()

        const started = await start(setup, token, job.name)
        expect(started.status).toBe(202)
        const { run_id } = z
            .object({ run_id: z.string() })
            .parse(await started.json())
        await ready(1, 2, 3, 4)
        await run([job])
        const stopped = await until(run_id, "failed")
        expect(world.mailed).toEqual([])
        expect(stopped?.error).toContain("Nobody has approved this")
        expect(stopped?.error).toContain("because it reaches people")

        const { request_id } = await heldBy(await again(setup, token, run_id))
        await approved(setup, browser, request_id)
        await until(run_id, "succeeded")
        expect(world.mailed).toEqual([[1, 2, 3, 4]])
    }
)

test(
    "one that was held is held each time it's run again, whatever it says by then, and goes on with what it picked",
    LONG,
    async () => {
        const { setup, world, browser, token } = await withLetters()
        const job = careless(world)
        listJobs([job])
        await run([job])

        await ready(1, 2, 3, 4)
        world.fails = "The printer is off"
        const { request_id } = await heldBy(await start(setup, token, job.name))
        const run_id = await approved(setup, browser, request_id)
        await until(run_id, "failed")

        for (const fails of ["The printer is still off", null]) {
            // None is left to pick, so a new start would reach no one
            world.fails = fails
            const asked = await heldBy(await again(setup, token, run_id))
            const page = await pageOf(setup, browser, asked.request_id)
            expect(page).toMatchObject({
                plan: { changes: 0 },
                stopped: "part-way"
            })
            expect(page.why).not.toBeNull()
            expect(world.mailed).toEqual([])
            await approved(setup, browser, asked.request_id)
            await until(run_id, fails === null ? "succeeded" : "failed")
        }
        expect(world.mailed).toEqual([[1, 2, 3, 4]])
    }
)

test(
    "one from before the app had approvals, which picked its letters, is held too, and carries on",
    LONG,
    async () => {
        const { setup, world, browser, token } = await withLetters()
        const job = careless(world)
        listJobs([job])
        await run([job])

        // As a version before the check ran it: its first step is the job's own
        const { bodies } = workflowsProcess()
        const body = bodies.get(job.workflow.name)
        if (body === undefined) {
            throw new Error("The job has no body")
        }
        bodies.set(job.workflow.name, (_input, context) =>
            mailThem(world, context)
        )
        await ready(1, 2)
        world.fails = "The printer is off"
        const old = await dbosWorkflows.start(
            job.workflow,
            {},
            { from_jobs: true }
        )
        await until(old, "failed")
        bodies.set(job.workflow.name, body)
        world.fails = null

        const { request_id } = await heldBy(await again(setup, token, old))
        expect(world.mailed).toEqual([])
        await approved(setup, browser, request_id)
        await until(old, "succeeded")
        expect(world.mailed).toEqual([[1, 2]])
    }
)

test(
    "one cut off part way carries on after a restart, though its own work has moved the numbers",
    LONG,
    async () => {
        const { setup, world, browser, token } = await withLetters()
        const job = careless(world)
        listJobs([job])
        await run([job])

        await ready(1, 2, 3)
        world.hangs = true
        const { request_id } = await heldBy(await start(setup, token, job.name))
        const run_id = await approved(setup, browser, request_id)
        await vi.waitFor(() => expect(world.mailed).toHaveLength(1), {
            timeout: 15_000,
            interval: 100
        })
        await stopWorkflows()
        world.hangs = false
        await run([job])
        await until(run_id, "succeeded")
        expect(world.mailed).toEqual([
            [1, 2, 3],
            [1, 2, 3]
        ])
    }
)

test("a run that gets going before the yes to it is saved waits for it", async () => {
    const [request] = await database
        .insert(job_requests)
        .values({
            job: "mail-the-ready",
            retry_of: "stopped",
            asked_with: "token"
        })
        .returning()
    const at = new Date("2026-12-01T10:00:00Z")
    const plan = { summary: "4 letters.", changes: 4 }
    expect(await approvalOf(database, "stopped")).toBeNull()

    let found: unknown = "waiting"
    const asking = await database.transaction(async (approving) => {
        const which = eq(job_requests.id, request?.id ?? "")
        await approving.select().from(job_requests).where(which).for("update")
        // Now on its queue, and running before the rest of this is done
        const answer = approvalOf(database, "stopped").then((approval) => {
            found = approval
        })
        await sleep(300)
        expect(found).toBe("waiting")
        await approving
            .update(job_requests)
            .set({
                state: "approved",
                decided_at: at,
                run_id: "stopped",
                approved_dry_run: { plan, outside: null }
            })
            .where(which)
        return { answer }
    })
    await asking.answer
    expect(found).toEqual({ at, plan, outside: null })
})

test(
    "a cleanup that stopped runs again at once, with nobody asked",
    LONG,
    async () => {
        const { setup, token } = await withLetters()
        let broken = true
        const job = defineJob({
            name: "clean-up",
            description: "Cleans up.",
            input: z.object({}),
            plan: async () => ({ summary: "Some would go.", changes: 1 }),
            outside: () => NOTHING_OUTSIDE,
            run: async (_input, { step }) => {
                await step("first", async () => null)
                if (broken) {
                    throw new Error("It broke")
                }
                return "Cleaned"
            }
        })
        listJobs([job])
        await run([job])
        const { run_id } = z
            .object({ run_id: z.string() })
            .parse(await (await start(setup, token, job.name)).json())
        await until(run_id, "failed")
        broken = false
        expect((await again(setup, token, run_id)).status).toBe(200)
        await until(run_id, "succeeded")
    }
)

test(
    "a step can ask what was approved and when, so it keeps to it whatever comes in as it runs",
    LONG,
    async () => {
        const { setup, world, browser, token } = await withLetters()
        const approvals: unknown[] = []
        const job = defineJob({
            name: "mail-the-approved",
            description:
                "Mails the letters that were ready as it was approved.",
            input: z.object({ preview: z.boolean().default(false) }),
            plan: async (from) => {
                const count = await countReady(from)
                return { summary: `${count} letters.`, changes: count }
            },
            outside: (_database, { preview }) =>
                preview ? NOTHING_OUTSIDE : { reaches_people: true, cost: 0 },
            run: async (_input, context) => {
                // More come in once it's running, after the check
                await context.step("more", async () => {
                    await ready(3, 4)
                    return null
                })
                await mailThem(world, context, async () => {
                    const approval = await context.approval()
                    approvals.push(approval)
                    return approval === null
                        ? []
                        : await pick(context.database, {
                              by: approval.at,
                              most: approval.plan.changes
                          })
                })
            }
        })
        listJobs([job])
        await run([job])

        await ready(1, 2)
        const { request_id } = await heldBy(await start(setup, token, job.name))
        const run_id = await approved(setup, browser, request_id)
        await until(run_id, "succeeded")
        expect(world.mailed).toEqual([[1, 2]])
        expect(approvals).toEqual([
            {
                at: expect.any(Date),
                plan: { summary: "2 letters.", changes: 2 },
                outside: { reaches_people: true, cost: 0 }
            }
        ])

        // One nobody had to approve is told so
        await database.execute(sql`truncate letters`)
        const { run_id: preview } = z
            .object({ run_id: z.string() })
            .parse(
                await (
                    await start(setup, token, job.name, { preview: true })
                ).json()
            )
        await until(preview, "succeeded")
        expect(approvals[1]).toBeNull()
        expect(world.mailed).toEqual([[1, 2], []])
    }
)
