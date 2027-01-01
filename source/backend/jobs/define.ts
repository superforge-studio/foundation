import { isDeepStrictEqual } from "node:util"
import { DBOS } from "@dbos-inc/dbos-sdk"
import { z } from "zod"
import type { Database } from "@/database"
import {
    AREA_NAMES,
    type Area,
    type AreaRequirements,
    type Level
} from "@/utilities/permissions"
import {
    defineWorkflow,
    type Workflow,
    type WorkflowContext
} from "../workflows/define"
import { outside_answer } from "./approval"
import { approvalOf, type JobApproval } from "./approved"
import { checkBeforeStarting } from "./check"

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

/** What a job's body runs with: a workflow's, and what was approved. */
export type JobContext = WorkflowContext & {
    /**
     * What a person approved this run for, and when, the last time if it's
     * been run again, or null when nobody has, since it needed no approval.
     * Ask it inside the step that picks what the run acts on, and pick
     * nothing they didn't see (README.md, "Keeping to what was approved")
     */
    approval: () => Promise<JobApproval | null>
}

/**
 * Extra permission areas a job needs beyond `jobs`: each listed area and the
 * level (`read` or `write`) required to start, approve, decline or retry it.
 * Dry runs, reviews and reading requests need at least `read` in each.
 */
export type JobAreas = AreaRequirements

/** No extra permission areas beyond `jobs`: the default for every job. */
export const NO_AREAS: JobAreas = Object.freeze({})

/** A job, as the routes and the workflows' list see it */
export type Job = {
    // Its name in the route, /api/jobs/:name: never rename one that has
    // shipped, since its workflow's runs are recorded under it
    name: string
    /** What it does, for the person or Claude choosing it */
    description: string
    /** Extra permission areas required beyond `jobs` (empty when none) */
    readonly areas: JobAreas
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
    /**
     * Whether what it says it would do outside the app comes from its input
     * alone, without a look in the database, so it holds however long ago a
     * run started and whatever that run has picked since
     */
    outsideIsFixed(): Promise<boolean>
}

/**
 * A job named `name`, which takes `input`, answers a dry run with `plan`,
 * reading only, says with `outside` whether it reaches people and what it
 * costs, and makes the change with `run`, a workflow's body: in batches,
 * each a step, every one safe to run again
 * (backend/workflows/README.md, "Steps"). Each run first checks that it
 * would still do what was approved (./check.ts), and `run` can ask what
 * that was, with `context.approval()`. A feature defines its own in its
 * `jobs.ts`, and lists them in index.ts's JOBS.
 */
export function defineJob<Input, Output>(definition: {
    name: string
    description: string
    /**
     * Extra permission areas beyond `jobs`, like `{ files: "write" }`:
     * starting, approving, declining or retrying requires each area at its
     * declared level, and dry runs, reviews and reading requests require at
     * least `read` in each. Omit when `jobs` alone is enough.
     */
    areas?: JobAreas
    /**
     * What it takes. A run reads its input again as it starts, so a schema
     * that turns it into something it wouldn't take itself is refused, in
     * the dry run already: take it as it comes, and change it in `plan`,
     * `outside` and `run`
     */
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
    run: (input: Input, context: JobContext) => Promise<Output>
}): Job {
    const { name, description, input, plan, title, run } = definition
    const areas = normalizeAreas(definition.areas)
    // Typecheck requires it, and one that got past typecheck without it is
    // read as not saying, never as reaching no one
    const outside: typeof definition.outside | undefined = definition.outside
    const ready = (data: Input): PreparedJob => ({
        input: data,
        plan: (database) => plan(database, data),
        outside: async (database) =>
            outside === undefined
                ? null
                : outside_answer.parse(await outside(database, data)),
        outsideIsFixed: async () =>
            outside !== undefined &&
            (await withoutLooking((database) => outside(database, data)))
    })
    const workflow = defineWorkflow({
        name: `job-${name}`,
        input,
        title,
        job: true,
        run: async (data, context) => {
            await checkBeforeStarting(ready(data), context)
            const run_id = DBOS.workflowID
            return await run(data, {
                ...context,
                approval: () => approvalOf(context.database, run_id)
            })
        }
    })
    return {
        name,
        description,
        areas,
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
            }
            const changed = changedByReading(input, parsed.data)
            return changed === null
                ? { ok: true, data: ready(parsed.data) }
                : { ok: false, error: changed }
        }
    }
}

// What's wrong with a job's input once its schema has read it, or null when
// the schema reads it as the same again, as the run does. One that doesn't
// would start a run that refuses its own input, or, where the schema turns
// cents into dollars, say, one with another amount than the dry run's
function changedByReading<Input>(
    schema: z.ZodType<Input>,
    read: Input
): z.core.$ZodIssue[] | null {
    const again = schema.safeParse(read)
    if (again.success && isDeepStrictEqual(again.data, read)) {
        return null
    }
    const places = again.success ? [[]] : again.error.issues.map(pathOf)
    return places.map((path) => ({
        code: "custom",
        path,
        input: read,
        message:
            "This job can't start with this until its code is fixed: its `input` schema turns it into something the schema doesn't read back as the same, and a run reads its input again. Take it as it comes, and change it in `plan`, `outside` and `run`."
    }))
}

function pathOf({ path }: z.core.$ZodIssue) {
    return path
}

// Whether `answer` can be worked out without the database, by handing it
// one that can't be touched. One that throws for any other reason hasn't
// answered, so it can't
async function withoutLooking(
    answer: (database: Database) => unknown
): Promise<boolean> {
    let looked = false
    const nothing = () => {
        looked = true
        throw new Error("The job looked in the database")
    }
    // Asserted, since nothing is ever read from it: whatever is, throws
    const untouchable = new Proxy(
        {},
        { get: nothing, has: nothing }
    ) as Database
    try {
        await answer(untouchable)
        return !looked
    } catch {
        return false
    }
}

// A job's name as words: "Prune sessions" for `prune-sessions`
function inWords(name: string) {
    const words = name.replaceAll("-", " ")
    return `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`
}

// Checks and freezes a job's declared areas so nothing mutates or passes an
// unknown area or `"none"` past typecheck
function normalizeAreas(areas: JobAreas | undefined): JobAreas {
    if (areas === undefined) {
        return NO_AREAS
    }
    const normalized: Partial<Record<Area, Exclude<Level, "none">>> = {}
    let count = 0
    for (const [key, level] of Object.entries(areas)) {
        if (level === undefined) {
            continue
        }
        const area = AREA_NAMES.find((listed) => listed === key)
        if (area === undefined) {
            throw new Error(`Unknown job area: "${key}"`)
        }
        if (level !== "read" && level !== "write") {
            throw new Error(
                `Job area "${area}" must require "read" or "write", not "${String(level)}"`
            )
        }
        normalized[area] = level
        count += 1
    }
    return count === 0 ? NO_AREAS : Object.freeze(normalized)
}
