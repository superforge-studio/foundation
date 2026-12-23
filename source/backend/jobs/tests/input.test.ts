import { beforeEach, expect, test, vi } from "vitest"
import { z } from "zod"
import { testApi } from "@/backend/tests/support/api"
import { job_requests } from "@/database/schema"
import { api_failure } from "@/utilities/schemas/failures"
import { defineJob, NOTHING_OUTSIDE } from "../define"
import {
    approve,
    failedRun,
    heldBy,
    listJobs,
    owner,
    send,
    start
} from "./support/jobs"

// A job's input is read as it's asked for and again as its run starts
// (../define.ts), so a schema that turns it into something it wouldn't take
// itself is refused, plainly, from the dry run on: never a run that refuses
// its own input, one that isn't the dry run's, or an approval that answers
// 500.

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
})

function reading<Input>(input: z.ZodType<Input>) {
    const job = defineJob({
        name: "read-this",
        description: "Reads what it's given.",
        input,
        plan: async (_database, read) => ({
            summary: `It read ${JSON.stringify(read)}.`,
            changes: 1
        }),
        outside: () => ({ reaches_people: true, cost: 0 }),
        run: async () => null
    })
    listJobs([job])
    return job
}

const answer = z.object({
    error: z.object({
        reason: z.string(),
        issues: z.array(z.object({ path: z.string(), message: z.string() }))
    })
})

const FAULTY: [string, z.ZodType, unknown, string][] = [
    [
        "into another shape",
        z.object({
            projects: z.string().transform((list) => list.split(","))
        }),
        { projects: "one,two" },
        "projects"
    ],
    [
        "into another value of the same shape",
        z.object({ cents: z.number().transform((cents) => cents / 100) }),
        { cents: 500 },
        ""
    ]
]

test.each(FAULTY)(
    "a schema that turns its input %s is refused, the dry run first, with nothing started or saved",
    async (_name, input, given, path) => {
        const setup = await testApi()
        const { token } = await owner(setup)
        const job = reading(input)
        for (const dry_run of [true, false]) {
            const refused = await send(
                setup,
                token,
                "POST",
                `/api/jobs/${job.name}`,
                { input: given, dry_run }
            )
            expect(refused.status).toBe(400)
            const { error } = answer.parse(await refused.json())
            expect(error.reason).toBe("invalid")
            expect(error.issues).toEqual([
                {
                    path,
                    message: expect.stringContaining("until its code is fixed")
                }
            ])
        }
        expect(setup.started).toEqual([])
        expect(await setup.database.select().from(job_requests)).toEqual([])
    }
)

test.each(FAULTY)(
    "a request for one that was already waiting says why it can't start, and approving it isn't a 500 (%s)",
    async (_name, input, given) => {
        const setup = await testApi()
        const { id, browser } = await owner(setup)
        const job = reading(input)
        const [waiting] = await setup.database
            .insert(job_requests)
            .values({
                job: job.name,
                input: given,
                asked_by: id,
                asked_with: "agent"
            })
            .returning()
        const request_id = waiting?.id ?? ""
        const reviewed = await send(
            setup,
            browser,
            "GET",
            `/api/jobs/requests/${request_id}/review`
        )
        expect(await reviewed.json()).toEqual({
            review: {
                ready: false,
                problem: expect.stringContaining("until its code is fixed")
            }
        })
        const pressed = await approve(setup, browser, request_id, "anything")
        expect(pressed.status).toBe(409)
        expect(api_failure.parse(await pressed.json()).error.reason).toBe(
            "dry-run-failed"
        )
        const queued = await setup.queued()
        expect(queued.map(({ workflow }) => workflow)).not.toContain(
            job.workflow.name
        )
    }
)

test("a schema that tidies its input, or fills in what's left out, starts as it did, with what it read", async () => {
    const setup = await testApi()
    const { token } = await owner(setup)
    const job = defineJob({
        name: "tidy-this",
        description: "Reads what it's given, tidied.",
        input: z.object({
            batch: z
                .string()
                .trim()
                .transform((batch) => batch.toLowerCase()),
            count: z.coerce.number().default(10)
        }),
        plan: async () => ({ summary: "One would change.", changes: 1 }),
        outside: () => NOTHING_OUTSIDE,
        run: async () => null
    })
    listJobs([job])
    const started = await start(setup, token, job.name, { batch: " October " })
    expect(started.status).toBe(202)
    expect(setup.started).toMatchObject([
        { input: { batch: "october", count: 10 } }
    ])
})

test("only a job that says what it does from its input alone runs again with nobody asked", async () => {
    const setup = await testApi()
    const { token } = await owner(setup)
    const made = (
        name: string,
        outside: Parameters<typeof defineJob>[0]["outside"]
    ) =>
        defineJob({
            name,
            description: "Changes something.",
            input: z.object({}),
            plan: async () => ({ summary: "One would change.", changes: 1 }),
            outside,
            run: async () => null
        })
    const fixed = made("costs-a-dollar", () => ({
        reaches_people: false,
        cost: 1
    }))
    const looks = made("costs-what-is-there", async (database) => {
        const waiting = await database.select().from(job_requests)
        return { reaches_people: false, cost: waiting.length * 0 }
    })
    const shrugs = made("costs-what-it-can-find", async (database) => {
        try {
            await database.select().from(job_requests)
        } catch {
            // Whatever it says without an answer isn't what it knows
        }
        return NOTHING_OUTSIDE
    })
    listJobs([fixed, looks, shrugs])
    for (const job of [fixed, looks, shrugs]) {
        failedRun(setup, {
            id: `failed-${job.name}`,
            workflow: job.workflow.name,
            input: {}
        })
        // Each starts at once
        expect((await start(setup, token, job.name)).status).toBe(202)
    }
    const again = async (name: string) =>
        await send(
            setup,
            token,
            "POST",
            `/api/workflows/runs/failed-${name}/retry`
        )
    expect((await again(fixed.name)).status).toBe(200)
    for (const job of [looks, shrugs]) {
        const { message } = await heldBy(await again(job.name))
        expect(message).toContain(
            "because it goes on with what it had already picked"
        )
    }
    expect(setup.retried).toEqual([`failed-${fixed.name}`])
})
