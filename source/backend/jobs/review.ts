import { createHash } from "node:crypto"
import { describeError } from "../workflows/runs"
import { approvalLimit, whyApproval } from "./approval"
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
          /** Names these numbers, which approving sends back */
          seen: string
      }
    | { ready: false; problem: string }

/**
 * The dry run of what was asked, now, reading only. Not ready, with why in
 * words, for one that can't start: its job is gone, what it was asked with
 * no longer fits it, the run it would run again isn't stopped, or its dry
 * run failed.
 */
export async function reviewRequest(
    variables: Pick<JobVariables, "database" | "workflows" | "live_settings">,
    request: JobRequest
): Promise<JobReview> {
    const ready = await readyToStart(variables, request)
    if (!ready.ok) {
        return { ready: false, problem: ready.error }
    }
    try {
        const { database } = variables
        const { summary, changes } = await ready.data.plan(database)
        const outside = await ready.data.outside(database)
        const limit = await approvalLimit(variables)
        return {
            ready: true,
            plan: { summary, changes },
            outside,
            why: whyApproval(outside, limit),
            seen: nameOf({ summary, changes }, outside)
        }
    } catch (error) {
        console.error("The dry run of a job someone asked for failed", {
            request_id: request.id,
            job: request.job,
            input: request.input,
            error
        })
        return { ready: false, problem: describeError(error) }
    }
}

// The job with what it was asked with, checked, or why it can't start
async function readyToStart(
    { workflows }: Pick<JobVariables, "workflows">,
    request: JobRequest
): AsyncOperationResult<PreparedJob, string> {
    const job = JOBS.find((listed) => listed.name === request.job)
    if (job === undefined) {
        return { ok: false, error: "This job isn't in the app any more." }
    }
    const prepared = job.prepare(request.input)
    if (!prepared.ok) {
        return {
            ok: false,
            error: "The job has changed since, and no longer takes what it was asked with. Ask for it again."
        }
    }
    if (request.retry_of !== null) {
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
        }
    }
    return { ok: true, data: prepared.data }
}

// A dry run's own name, the same for the same numbers and words, and
// another as soon as any of them differs
function nameOf({ summary, changes }: JobPlan, outside: JobOutside | null) {
    const numbers = [
        summary,
        changes,
        outside?.reaches_people ?? null,
        outside?.cost ?? null
    ]
    return createHash("sha256").update(JSON.stringify(numbers)).digest("hex")
}
