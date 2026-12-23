import type { DBOS, WorkflowStatus } from "@dbos-inc/dbos-sdk"
import type { Workflow } from "./define"

// A step as DBOS lists it, which its package doesn't name
type StepInfo = NonNullable<
    Awaited<ReturnType<typeof DBOS.listWorkflowSteps>>
>[number]

// Runs of the workflows as the API answers them: what DBOS
// says of each (engine.ts asks it through its own functions, never its
// tables), in words a person reads, with times as ISO strings and what went
// in and out as JSON text.

/** Where a run is: waiting its turn, running, finished, failed or stopped. */
export const RUN_STATUSES = [
    "queued",
    "running",
    "succeeded",
    "failed",
    "canceled"
] as const

export type RunStatus = (typeof RUN_STATUSES)[number]

/** A run, as the list of runs shows it. */
export type Run = {
    id: string
    workflow: string
    // What it's called, from its workflow's `title` and its input
    title: string
    status: RunStatus
    // What it was started with, as JSON
    input: string
    // What made it fail, for a failed run
    error: string | null
    created_at: string
    completed_at: string | null
}

/** A step a run has finished, or failed at. */
export type RunStep = {
    // Its place in the run, from 0, as DBOS counts it
    number: number
    name: string
    status: "done" | "failed"
    output: string | null
    error: string | null
    started_at: string | null
    completed_at: string | null
}

/** A run with what it returned and every step it has finished. */
export type RunWithSteps = Run & { output: string | null; steps: RunStep[] }

/** A step as the API answers it, with its place among the run's steps. */
export type ShownStep = RunStep & {
    // Its place among the run's steps, from 0: `number` is DBOS's count,
    // which can skip what it keeps that isn't a step
    index: number
}

/**
 * A run as its own page asks for it (`GET /api/workflows/runs/:id`): its
 * first few steps, its last ones and every one that failed, with how many
 * it has in all, since a run can take thousands of steps, as an import
 * does, a step a record. The rest are a page at a time
 * (`GET /api/workflows/runs/:id/steps`, `stepsBefore`).
 */
export type ShownRun = Run & {
    output: string | null
    step_count: number
    steps: ShownStep[]
}

// How many of a run's first steps, and of its last, its page is sent
export const FIRST_STEPS = 3
export const LAST_STEPS = 20

// The most steps one page of a run's steps has
export const MOST_STEPS = 200

// The most runs one page of the list has
export const MOST_RUNS = 200

/** A run's place in the list of runs: when it was made, then its id. */
export type RunPlace = Pick<Run, "id" | "created_at">

/**
 * Sorts runs as the list has them, newest first. Runs a write queued
 * together were made in the same millisecond, so their ids settle which
 * comes first, and a page can start after any run without missing one or
 * showing one twice.
 */
export function newestFirst(one: RunPlace, other: RunPlace) {
    const later = Date.parse(other.created_at) - Date.parse(one.created_at)
    if (later !== 0) {
        return later
    } else if (one.id === other.id) {
        return 0
    } else {
        return one.id < other.id ? 1 : -1
    }
}

/** A run's place as one string, which the next page is asked for with. */
export function placeText({ id, created_at }: RunPlace) {
    return `${Date.parse(created_at)}-${id}`
}

/** The place `placeText` wrote, or null for anything else. */
export function placeOf(text: string): RunPlace | null {
    // Twelve to fourteen digits of milliseconds: every date from 1973 to
    // the year 5138, so it's always one a Date can hold
    const [, made, id] = /^(\d{12,14})-([\s\S]+)$/.exec(text) ?? []
    if (made === undefined || id === undefined) {
        return null
    } else {
        return { id, created_at: new Date(Number(made)).toISOString() }
    }
}

/** The statuses DBOS has for a run's, which `runStatus` reads back. */
export const DBOS_STATUSES = {
    queued: ["ENQUEUED", "DELAYED"],
    running: ["PENDING"],
    succeeded: ["SUCCESS"],
    failed: ["ERROR", "MAX_RECOVERY_ATTEMPTS_EXCEEDED"],
    canceled: ["CANCELLED"]
} as const satisfies Record<RunStatus, WorkflowStatus["status"][]>

/** What DBOS's statuses mean, in a run's words. */
export function runStatus(status: string): RunStatus {
    switch (status) {
        case "ENQUEUED":
        case "DELAYED":
            return "queued"
        case "PENDING":
            return "running"
        case "SUCCESS":
            return "succeeded"
        case "CANCELLED":
            return "canceled"
        default:
            // ERROR, and MAX_RECOVERY_ATTEMPTS_EXCEEDED: a run that kept
            // crashing its process
            return "failed"
    }
}

/**
 * Whether a run belongs on the list of runs: every one but a quiet
 * workflow's (`quiet` in `defineWorkflow`), which shows only once it has
 * failed. A quiet run still opens by its id.
 */
export function worthListing(
    status: Pick<WorkflowStatus, "workflowName" | "status">,
    quiet: Set<string>
) {
    return (
        !quiet.has(status.workflowName) || runStatus(status.status) === "failed"
    )
}

/** A run from what DBOS says of it, named by its workflow when it has one. */
export function runOf(status: WorkflowStatus, workflows: Workflow[]): Run {
    // DBOS keeps a run's arguments as a list; a workflow here takes one
    const input = status.input?.[0]
    const workflow = workflows.find((each) => each.name === status.workflowName)
    const finished = !["ENQUEUED", "DELAYED", "PENDING"].includes(status.status)
    const completed =
        status.completedAt ?? (finished ? status.updatedAt : undefined)
    return {
        id: status.workflowID,
        workflow: status.workflowName,
        title: workflow?.title(input) ?? status.workflowName,
        status: runStatus(status.status),
        input: asJson(input) ?? "null",
        error: status.error === undefined ? null : describeError(status.error),
        created_at: new Date(status.createdAt).toISOString(),
        completed_at:
            completed === undefined ? null : new Date(completed).toISOString()
    }
}

/**
 * Whether only a person logged in on the dashboard may run `run` again
 * (`only_people_retry` in `defineWorkflow`), read from its input as the
 * run shows it. One whose input can't be read back is a person's too, when
 * its workflow asks.
 */
export function onlyPeopleRetry(
    run: Pick<Run, "workflow" | "input">,
    workflows: Workflow[]
) {
    const workflow = workflows.find((each) => each.name === run.workflow)
    return workflow?.only_people_retry(inputOfRun(run)) ?? false
}

/**
 * What a run was started with, from the JSON it's shown as (`asJson`), or
 * undefined for one that couldn't be shown as JSON.
 */
export function inputOfRun(run: Pick<Run, "input">): unknown {
    try {
        return JSON.parse(run.input)
    } catch (error) {
        console.warn("A run's input couldn't be read back", { error })
        return undefined
    }
}

/** A run with what it returned and its steps, for its own page. */
export function runWithStepsOf(
    status: WorkflowStatus,
    steps: StepInfo[],
    workflows: Workflow[]
): RunWithSteps {
    return {
        ...runOf(status, workflows),
        output: asJson(status.output),
        steps: steps.filter(({ name }) => !name.startsWith(PATCH)).map(stepOf)
    }
}

// What DBOS calls the mark `DBOS.patch()` leaves among a run's steps, which
// says which version of its workflow started it and isn't work it did
const PATCH = "DBOS.patch-"

/**
 * `run` as its own page is sent it: its first `FIRST_STEPS` steps, its
 * last `LAST_STEPS` and every one that failed, in order, each with its
 * place among them, and how many it has. A run with no more than those
 * has them all.
 */
export function shownRun(run: RunWithSteps): ShownRun {
    const { steps, ...rest } = run
    const last = steps.length - LAST_STEPS
    return {
        ...rest,
        step_count: steps.length,
        steps: steps.flatMap((step, index) =>
            index < FIRST_STEPS || index >= last || step.status === "failed"
                ? [{ ...step, index }]
                : []
        )
    }
}

/**
 * A page of `steps`: the `limit` just before the one at `before` (from the
 * last when it's null), in order, and where the page before them starts,
 * null once it's reached the first.
 */
export function stepsBefore(
    steps: RunStep[],
    before: number | null,
    limit: number
): { steps: ShownStep[]; next_before: number | null } {
    const end = Math.min(before ?? steps.length, steps.length)
    const start = Math.max(0, end - limit)
    return {
        steps: steps
            .slice(start, end)
            .map((step, offset) => ({ ...step, index: start + offset })),
        next_before: start > 0 ? start : null
    }
}

/** A run's step from what DBOS says of it. */
export function stepOf(step: StepInfo): RunStep {
    return {
        number: step.functionID,
        name: step.name,
        status: step.error === null ? "done" : "failed",
        output: step.error === null ? asJson(step.output) : null,
        error: step.error === null ? null : describeError(step.error),
        started_at: isoOrNull(step.startedAtEpochMs),
        completed_at: isoOrNull(step.completedAtEpochMs)
    }
}

/**
 * Where a stopped run starts again: the step it failed at, so the ones
 * before keep what they returned, or just after the last it finished,
 * when it stopped between steps.
 */
export function retryFrom(steps: RunStep[]) {
    const failed = steps.find((step) => step.status === "failed")
    if (failed !== undefined) {
        return failed.number
    } else {
        return Math.max(-1, ...steps.map((step) => step.number)) + 1
    }
}

function isoOrNull(epoch: number | undefined) {
    return epoch === undefined ? null : new Date(epoch).toISOString()
}

// A value as JSON text for a person to read, or null for nothing at all
function asJson(value: unknown) {
    if (value === undefined) {
        return null
    } else {
        try {
            return JSON.stringify(value, null, 2) ?? null
        } catch (error) {
            console.warn("A run's value couldn't be shown as JSON", { error })
            return String(value)
        }
    }
}

/**
 * What an error says, however DBOS kept it: an Error, or what one was
 * serialized to.
 */
export function describeError(error: unknown): string {
    return withoutParams(said(error))
}

// A failed query's message without the values it was sent, which Drizzle
// puts after `params:`, wherever in a message it is, as in DBOS's of a step
// that ran out of tries. This is answered to people, whoever may read the
// runs: the values are in the server's logs, with the run's ID
function withoutParams(message: string) {
    return message.includes("Failed query:")
        ? message.replace(/\nparams: [\s\S]*$/, "")
        : message
}

function said(error: unknown): string {
    if (error instanceof Error) {
        return error.message
    } else if (typeof error === "string") {
        return error
    } else if (
        typeof error === "object" &&
        error !== null &&
        "message" in error &&
        typeof error.message === "string"
    ) {
        return error.message
    } else {
        return asJson(error) ?? "It failed without saying why"
    }
}
