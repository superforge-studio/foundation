import {
    type NotPermitted,
    type PermissionVariables,
    whyJobNotPermitted,
    whyNotPermitted
} from "../auth/logged-in"
import { describeError, type RunWithSteps } from "../workflows/runs"
import { GOES_ON, howFar, type Stopped } from "./again"
import { approvalLimit, dryRunName, whyApproval } from "./approval"
import type { JobOutside, JobPlan, PreparedJob } from "./define"
import { JOBS } from "./index"
import type { JobRequest } from "./read"
import type { JobVariables } from "./start"

// What a person approves from (README.md, "Approval"): the job's dry run,
// worked out afresh as the page asks and again as they press Approve, from
// exactly what was asked, so what starts is what they read.

/** A request's dry run, or why there's nothing to approve. */
export type JobReview =
    | {
          ready: true
          plan: JobPlan
          /** What it would do outside the app, null when it doesn't say */
          outside: JobOutside | null
          /** Why it needs approval, null if it no longer would */
          why: string | null
          /**
           * How far the stopped run it would run again had got, null for a
           * new start. One that's `part-way` goes on from there, so these
           * numbers are a new start's and not what it would do
           */
          stopped: Stopped | null
          /** Names these numbers, which approving sends back */
          seen: string
      }
    | { ready: false; problem: string }

/**
 * The dry run of what was asked, now, reading only. Refuses before planning
 * if the caller lacks `jobs: "write"` or `read` of any extra area the job
 * declares. Not ready, with why in words, for one that can't start: its job
 * is gone, what it was asked with no longer fits it, the run it would run
 * again isn't stopped, or its dry run failed.
 */
export async function reviewRequest(
    variables: Pick<JobVariables, "database" | "workflows" | "live_settings"> &
        PermissionVariables,
    request: JobRequest
): AsyncOperationResult<JobReview, { refused: NotPermitted }> {
    const job = JOBS.find((listed) => listed.name === request.job)
    const refused =
        whyNotPermitted(variables, "jobs", "write") ??
        (job === undefined ? null : whyJobNotPermitted(variables, job, "plan"))
    if (refused !== null) {
        return { ok: false, error: { refused } }
    }
    const ready = await readyToStart(variables, request)
    if (!ready.ok) {
        return { ok: true, data: { ready: false, problem: ready.error } }
    }
    const { prepared, run } = ready.data
    try {
        const { database } = variables
        const { summary, changes } = await prepared.plan(database)
        const outside = await prepared.outside(database)
        const limit = await approvalLimit(variables)
        return {
            ok: true,
            data: {
                ready: true,
                plan: { summary, changes },
                outside,
                why:
                    whyApproval(outside, limit) ??
                    (run === null ? null : GOES_ON),
                stopped: run === null ? null : howFar(run),
                seen: dryRunName({ summary, changes }, outside)
            }
        }
    } catch (error) {
        console.error("The dry run of a job someone asked for failed", {
            request_id: request.id,
            job: request.job,
            input: request.input,
            error
        })
        return {
            ok: true,
            data: { ready: false, problem: describeError(error) }
        }
    }
}

// The job with what it was asked with, checked, and the stopped run it was
// asked to run again, if it was, or why it can't start
async function readyToStart(
    { workflows }: Pick<JobVariables, "workflows">,
    request: JobRequest
): AsyncOperationResult<
    { prepared: PreparedJob; run: RunWithSteps | null },
    string
> {
    const job = JOBS.find((listed) => listed.name === request.job)
    if (job === undefined) {
        return { ok: false, error: "This job isn't in the app any more." }
    }
    const prepared = job.prepare(request.input)
    if (!prepared.ok) {
        return {
            ok: false,
            error: `The job doesn't take what it was asked with: ${prepared.error.map(({ message }) => message).join(" ")}`
        }
    }
    if (request.retry_of === null) {
        return { ok: true, data: { prepared: prepared.data, run: null } }
    }
    const run = await workflows.run(request.retry_of)
    if (run === null) {
        return {
            ok: false,
            error: "The stopped run it would start again isn't there any more."
        }
    } else if (run.status !== "failed" && run.status !== "canceled") {
        return {
            ok: false,
            error: "The run it would start again isn't stopped any more."
        }
    } else {
        return { ok: true, data: { prepared: prepared.data, run } }
    }
}
