import { DBOS, Error as DBOSErrors, type StepConfig } from "@dbos-inc/dbos-sdk"
import { z } from "zod"
import type { Database } from "@/database"
import type { Storage } from "@/database/storage"
import { MINUTE } from "@/utilities/primitives/durations"
import type { EventName, EventsFor } from "./events"
import { workflowsProcess } from "./process"
import type { QueueName } from "./queues"
import type { Run, RunPlace, RunStatus, RunWithSteps } from "./runs"

/**
 * A workflow: work that runs in the background, outside any request, and
 * picks up where it stopped when the process does (README.md). A feature
 * defines its own in its `workflows.ts` with `defineWorkflow`, lists them
 * in index.ts's WORKFLOWS. A write queues one in its own transaction with
 * `queueWorkflow`, or an event it's `on` with `queueEvent` (queue.ts), and
 * a route can start one with `context.var.workflows.start(workflow,
 * input)`.
 */
export type Workflow<Input = unknown> = {
    // Its name in DBOS's tables, which runs already in flight are recorded
    // under: never rename one that has shipped
    name: string
    queue: QueueName
    // The events that start a run of it (events.ts), when a write queues
    // one: none when it's only ever queued or started by name
    on: readonly EventName[]
    // Whether its runs stay out of the list of runs (/api/workflows/runs)
    // unless one fails: a workflow that's plumbing, like sending a webhook
    // on, which only needs its retries
    quiet: boolean
    // The cron schedule it runs on by itself, in UTC (engine.ts applies
    // it), or null for one that only runs when it's queued or started
    schedule: string | null
    // What it's started with, checked as each run starts
    input: z.ZodType<Input>
    // What a run of it is called in the list of runs, from what it was
    // started with as DBOS kept it, or null when that no longer fits the
    // workflow
    title: (stored: unknown) => string | null
    // Whether only a person logged in on the dashboard may run a stopped run
    // of it again (routes.ts), from what it was started with as DBOS kept
    // it: always so when that no longer fits a workflow that asks
    only_people_retry: (stored: unknown) => boolean
    // Whether it's a job's (backend/jobs/define.ts), whose runs only the
    // jobs' own code starts and runs again, since some need a person's
    // approval first (`FromJobs`, below)
    job: boolean
}

/** What a workflow's body runs with. */
export type WorkflowContext = {
    database: Database
    storage: Storage
    /**
     * Runs `callback` as a step: once it has returned, a run that starts
     * again, after a restart or a deploy, gets back what it returned rather
     * than running it again. One that throws is tried again (STEP below).
     * Each step in a run needs a name of its own.
     */
    step: <Result>(
        name: string,
        callback: () => Promise<Result>
    ) => Promise<Result>
}

/**
 * What the jobs' own code, and nothing else, says as it starts a job's
 * workflow or runs one again (backend/jobs/start.ts, retry.ts, approve.ts):
 * that whether it needs a person's approval has been settled. Anything else
 * that tries is refused, so no route can start one around the approval.
 */
export type FromJobs = { from_jobs?: true }

/**
 * How a route starts workflows, and reads and retries their runs:
 * `context.var.workflows` (engine.ts's, through DBOS's own functions, never
 * its tables).
 */
export type Workflows = {
    /**
     * Puts a run of `workflow` on its queue, and answers its id. Starting
     * one under an id that's taken, running or finished, finds the one
     * there rather than starting another (DBOS's rule), so a route that
     * names the run after what it's for can start it twice harmlessly. A
     * job's workflow throws: `startJob` starts it (backend/jobs/start.ts).
     */
    start<Input>(
        workflow: Workflow<Input>,
        input: Input,
        options?: { id?: string } & FromJobs
    ): Promise<string>
    /**
     * The latest runs, newest first, of every workflow: only those with
     * `status`, when it's given, and only those after the run at `before`
     * in the list, which is how the next page is read.
     */
    runs(options?: {
        limit?: number
        status?: RunStatus
        before?: RunPlace
    }): Promise<Run[]>
    /** One run, with what it returned and each step it has finished. */
    run(id: string): Promise<RunWithSteps | null>
    /**
     * Runs a failed or canceled run again under its id, from the step it
     * stopped at: the steps before it keep what they returned, and aren't
     * run again. A job's run is left as it is, answered `a-job`: `retryRun`
     * runs any run again (backend/jobs/retry.ts).
     */
    retry(
        id: string,
        options?: FromJobs
    ): AsyncOperationResult<null, "not-found" | "not-stopped" | "a-job">
}

/**
 * Throws for a job's workflow that something but the jobs' own code is
 * starting: a mistake in the code, since it would start with no one asked.
 */
export function refuseJob(
    workflow: Pick<Workflow, "name" | "job">,
    { from_jobs }: FromJobs
) {
    if (workflow.job && from_jobs !== true) {
        throw new Error(
            `The ${workflow.name} workflow is a job's: start it with startJob (backend/jobs/start.ts), which asks for a person's approval when it needs one`
        )
    }
}

// How a step is tried: again after 10 seconds when it throws, then twice as
// long each time, 8 attempts in all, which is about 21 minutes before the
// run fails. Every step can run again safely (README.md, "Steps"), so a
// database or a service that's down for a few minutes only delays a run.
// One attempt that runs for 10 minutes has hung, and counts as failed.
const STEP: StepConfig = {
    retriesAllowed: true,
    maxAttempts: 8,
    intervalSeconds: 10,
    backoffRate: 2,
    timeoutMS: 10 * MINUTE,
    // By its name, not `instanceof`: a dev server evaluates this module again
    // as it changes, which makes the class anew
    shouldRetry: (error) => !(error instanceof Error && error.name === STOP_RUN)
}

/**
 * What a step throws when trying again can't change the answer, like a job
 * nobody has approved: the run fails at once, with this as why, rather than
 * after STEP's 21 minutes of tries.
 */
export class StopRun extends Error {
    override name = STOP_RUN
}

const STOP_RUN = "StopRun"

/**
 * What a scheduled workflow's run takes: the moment its schedule fired, as
 * an ISO string. Its `input` is this, or one this fits.
 */
export const scheduled_input = z.object({ scheduled_at: z.string() })

export type ScheduledInput = z.infer<typeof scheduled_input>

/**
 * A workflow named `name`, on the `queue` queue (`background` unless it
 * says), which runs `run` with its input, once that's checked with `input`.
 * Its body only ever reads and writes through `context.step`, and calls
 * operations, the same functions the routes call, to do so (README.md).
 * `on` names the events that start it, each one whose data fits its input,
 * `schedule` the cron schedule it runs on by itself, for a workflow that
 * takes `scheduled_input`, `quiet` keeps its runs out of the list of runs
 * unless one fails, and `only_people_retry` says which runs a connected app
 * or an API token may never run again.
 */
export function defineWorkflow<Input, Output>(definition: {
    name: string
    queue?: QueueName
    input: z.ZodType<Input>
    on?: EventsFor<Input>[]
    // Five fields, or six with seconds first, in UTC: `0 * * * *` is each
    // hour on the hour, `30 13 * * 1-5` weekdays at 13:30
    schedule?: ScheduledInput extends Input ? string : never
    quiet?: boolean
    // What a run is called in the list of runs, like "Tell the team about
    // ada@example.com"; the workflow's name when it has none
    title?: (input: Input) => string
    // Which of its runs only a person logged in on the dashboard may run
    // again, by what it was started with: one that texts a customer, say
    only_people_retry?: (input: Input) => boolean
    // Only `defineJob` says so (backend/jobs/define.ts)
    job?: true
    run: (input: Input, context: WorkflowContext) => Promise<Output>
}): Workflow<Input> {
    const { name, input, run, title, schedule, only_people_retry } = definition

    // A run its schedule fired is handed the moment it fired, which DBOS
    // keeps as its first argument: made the input a scheduled run takes
    const fromStored = (stored: unknown) =>
        schedule === undefined ? stored : firedAt(stored)

    // Whichever evaluation of the feature's module came last is what runs.
    // A run's input was stored by whatever version started it, so it's
    // checked against this one before anything steers on it.
    workflowsProcess().bodies.set(name, async (stored, context) => {
        const parsed = input.safeParse(fromStored(stored))
        if (!parsed.success) {
            console.error("A workflow's input doesn't fit it", {
                workflow: name,
                run_id: DBOS.workflowID,
                input: stored,
                issues: parsed.error.issues
            })
            throw new Error(`The ${name} workflow's input doesn't fit it`)
        } else {
            return await run(parsed.data, context)
        }
    })
    return {
        name,
        queue: definition.queue ?? "background",
        on: definition.on ?? [],
        quiet: definition.quiet ?? false,
        schedule: schedule ?? null,
        input,
        title: (stored) => {
            const parsed = input.safeParse(fromStored(stored))
            if (!parsed.success) {
                return null
            } else if (title === undefined) {
                return name
            } else {
                return title(parsed.data)
            }
        },
        only_people_retry: (stored) => {
            if (only_people_retry === undefined) {
                return false
            } else {
                const parsed = input.safeParse(fromStored(stored))
                return !parsed.success || only_people_retry(parsed.data)
            }
        },
        job: definition.job ?? false
    }
}

// The input a scheduled run takes, from the moment its schedule fired, as
// DBOS hands it (a Date), or as a run queued by hand was given it
function firedAt(stored: unknown) {
    if (stored instanceof Date) {
        return { scheduled_at: stored.toISOString() }
    } else if (typeof stored === "string") {
        return { scheduled_at: stored }
    } else {
        return stored
    }
}

/**
 * Registers `workflow` with DBOS, once a process, which has to come before
 * DBOS launches (engine.ts does it as it starts). What DBOS runs looks up
 * the body as it starts, so it's always the latest.
 */
export function register(workflow: Workflow) {
    const { registered } = workflowsProcess()
    if (!registered.has(workflow.name)) {
        registered.set(
            workflow.name,
            DBOS.registerWorkflow(
                (input: unknown) => runBody(workflow, input),
                {
                    name: workflow.name
                }
            )
        )
    }
}

// A run of a workflow, as DBOS starts it, with what this process runs
// workflows with. One that throws is logged with what it was started with,
// and so is each try of a step that does, so whoever a run was about can
// be found by what's in its input
async function runBody(workflow: Workflow, input: unknown) {
    const { bodies, dependencies } = workflowsProcess()
    const body = bodies.get(workflow.name)
    if (body === undefined) {
        throw new Error(`The ${workflow.name} workflow has no body`)
    } else if (dependencies === null) {
        throw new Error("A workflow ran before the workflows started")
    } else {
        const run = { workflow: workflow.name, run_id: DBOS.workflowID, input }
        try {
            return await body(input, {
                database: dependencies.database,
                storage: dependencies.storage,
                step: (name, callback) =>
                    DBOS.runStep(
                        () => tried(callback, { ...run, step: name }),
                        {
                            ...STEP,
                            name
                        }
                    )
            })
        } catch (error) {
            // One someone canceled hasn't failed, nor has one another server
            // is running already
            if (
                !(
                    error instanceof DBOSErrors.DBOSWorkflowCancelledError ||
                    error instanceof DBOSErrors.DBOSWorkflowConflictError
                )
            ) {
                console.error("A workflow's run threw", { ...run, error })
            }
            throw error
        }
    }
}

// One try of a step, logged if it throws, with which try it was
async function tried<Result>(
    callback: () => Promise<Result>,
    step: Record<string, unknown>
) {
    try {
        return await callback()
    } catch (error) {
        console.warn("A workflow's step threw", {
            ...step,
            attempt: DBOS.stepStatus?.currentAttempt,
            attempts: DBOS.stepStatus?.maxAttempts,
            error
        })
        throw error
    }
}
