import { z } from "zod"
import type { Database } from "@/database"
import {
    defineWorkflow,
    type Workflow,
    type WorkflowContext
} from "../workflows/define"

// A job: a change to the app's data that someone on the team, or Claude
// acting as one of them, starts on purpose, like cleaning up old rows or
// fixing a batch of contacts. Its code is in the codebase, reviewed and
// deployed like any other, and it runs as a workflow, in batches, picking
// up where it stopped (README.md). Nothing changes data any other way:
// never a script against production, never code sent to the server. One
// that reaches people, or costs more than the app's limit, starts only
// once a person approves it (./start.ts).

/** What a dry run answers: what the job would change, without changing it */
export type JobPlan = {
    /** In a sentence, for a person or Claude to read before going ahead */
    summary: string
    /** How many rows, or things, it would change */
    changes: number
}

// What a job says it does outside the app, checked as it's answered: a cost
// that isn't a number, or is less than nothing, is no answer
const outside_answer = z.object({
    reaches_people: z.boolean(),
    cost: z.union([z.number().min(0), z.literal("unknown")])
})

/**
 * What starting a job with some input would do outside the app, which
 * decides whether a person has to approve it first (./approval.ts)
 */
export type JobOutside = {
    /**
     * Whether it reaches anyone: an email, a text, a call, a letter, an
     * invite, a post people see, whether it sends them itself or starts
     * what does
     */
    reaches_people: boolean
    /**
     * What it's expected to cost in US dollars, whoever is paid: 0 for
     * nothing, and `"unknown"` for one that spends and can't say how much
     */
    cost: number | "unknown"
}

/** What most jobs do outside the app: reach no one, and spend nothing. */
export const NOTHING_OUTSIDE: JobOutside = { reaches_people: false, cost: 0 }

/** A job, as the routes and the workflows' list see it */
export type Job = {
    // Its name in the route, /api/jobs/:name: never rename one that has
    // shipped, since its workflow's runs are recorded under it
    name: string
    /** What it does, for the person or Claude choosing it */
    description: string
    /** What it takes, as JSON Schema, for whoever calls it */
    input_schema: z.core.JSONSchema.BaseSchema
    /** The workflow that makes the change, which WORKFLOWS lists */
    workflow: Workflow
    /** What it's called for this input, or by its name when it doesn't fit */
    title(given: unknown): string
    /** Checks what it was given, and answers the job ready to plan or start */
    prepare(given: unknown): OperationResult<PreparedJob, z.core.$ZodIssue[]>
}

/**
 * A job with its input checked. It has no way to start by itself: that's
 * `startJob` (./start.ts), which asks for approval first when it's needed
 */
export type PreparedJob = {
    /** The input as the job's schema reads it, which its run is given */
    input: unknown
    /** The dry run: what it would change, reading only */
    plan(database: Database): Promise<JobPlan>
    /**
     * What it would do outside the app, reading only, or null for a job
     * that doesn't say. Throws when what the job says isn't an answer
     */
    outside(database: Database): Promise<JobOutside | null>
}

/**
 * A job named `name`, which takes `input`, answers a dry run with `plan`,
 * reading only, says with `outside` whether it reaches people and what it
 * costs, and makes the change with `run`, a workflow's body: in batches,
 * each a step, every one safe to run again
 * (backend/workflows/README.md, "Steps"). A feature defines its own in its
 * `jobs.ts`, and lists them in index.ts's JOBS.
 */
export function defineJob<Input, Output>(definition: {
    name: string
    description: string
    input: z.ZodType<Input>
    plan: (database: Database, input: Input) => Promise<JobPlan>
    /**
     * Whether this start of it reaches people, and what it's expected to
     * cost, worked out from its input, reading only: `() =>
     * NOTHING_OUTSIDE` for one that does neither
     */
    outside: (
        database: Database,
        input: Input
    ) => JobOutside | Promise<JobOutside>
    title?: (input: Input) => string
    run: (input: Input, context: WorkflowContext) => Promise<Output>
}): Job {
    const { name, description, input, plan, title, run } = definition
    // Typecheck requires it, and one that got past typecheck without it is
    // read as not saying, never as reaching no one
    const outside: typeof definition.outside | undefined = definition.outside
    const workflow = defineWorkflow({
        name: `job-${name}`,
        input,
        title,
        job: true,
        run
    })
    return {
        name,
        description,
        input_schema: z.toJSONSchema(input, { io: "input" }),
        workflow,
        title(given) {
            const parsed = input.safeParse(given)
            return title !== undefined && parsed.success
                ? title(parsed.data)
                : inWords(name)
        },
        prepare(given) {
            const parsed = input.safeParse(given)
            if (!parsed.success) {
                return { ok: false, error: parsed.error.issues }
            } else {
                return {
                    ok: true,
                    data: {
                        input: parsed.data,
                        plan: (database) => plan(database, parsed.data),
                        outside: async (database) =>
                            outside === undefined
                                ? null
                                : outside_answer.parse(
                                      await outside(database, parsed.data)
                                  )
                    }
                }
            }
        }
    }
}

// A job's name as words: "Prune sessions" for `prune-sessions`
function inWords(name: string) {
    const words = name.replaceAll("-", " ")
    return `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`
}
