import { eq } from "drizzle-orm"
import type { z } from "zod"
import type { Database } from "@/database"
import { job_requests } from "@/database/schema"
import {
    type NotPermitted,
    whyJobNotPermitted,
    whyNotPermitted
} from "../auth/logged-in"
import { announce } from "../live/announce"
import type { Workflows } from "../workflows/define"
import { queueWorkflow } from "../workflows/queue"
import { type approved_dry_run, databaseNow, runOfRequest } from "./approved"
import { JOBS } from "./index"
import { findRequest, type JobRequest } from "./read"
import { reviewRequest } from "./review"
import type { JobVariables } from "./start"

// Approving a request (README.md, "Approval"): the only thing that ever
// starts one, and at most once, whoever presses it, however often.

/** Why a request wasn't approved. */
export type NotApproved =
    | { reason: "not-found" }
    // Someone approved or declined it first
    | { reason: "already-decided"; state: JobRequest["state"] }
    // There's nothing to approve: its dry run fails, or it can't start
    | { reason: "dry-run-failed"; problem: string }
    // The numbers aren't the ones the person was looking at
    | { reason: "numbers-changed" }
    // Whoever's asking doesn't reach `jobs` or the extra areas this job names
    | { refused: NotPermitted }

/**
 * Starts exactly what the request at `id` asked for, once, as approved by
 * whoever's asking, and answers its run's id. Its dry run is worked out
 * again first, and unless it's the one named `seen`, which the person was
 * looking at, nothing starts and they're asked again. The approval and its
 * run are one transaction, behind the request's row, so of two clicks, two
 * tabs or two people, one starts it and the rest find it decided.
 */
export async function approveRequest(
    variables: JobVariables,
    { id, seen }: { id: string; seen: string }
): AsyncOperationResult<string, NotApproved> {
    const { database, workflows, user } = variables
    const request = await findRequest(database, id)
    if (request === undefined) {
        return { ok: false, error: { reason: "not-found" } }
    }
    const job = JOBS.find((listed) => listed.name === request.job)
    const refused =
        whyNotPermitted(variables, "jobs", "write") ??
        (job === undefined ? null : whyJobNotPermitted(variables, job, "start"))
    if (refused !== null) {
        return { ok: false, error: { refused } }
    }
    if (request.state !== "waiting") {
        return {
            ok: false,
            error: { reason: "already-decided", state: request.state }
        }
    }
    // Taken first, so anything that comes in from here on is after the yes,
    // whether or not the numbers below caught it
    const pressed_at = await databaseNow(database)
    const reviewed = await reviewRequest(variables, request)
    if (!reviewed.ok) {
        return reviewed
    }
    const review = reviewed.data
    if (!review.ready) {
        return {
            ok: false,
            error: { reason: "dry-run-failed", problem: review.problem }
        }
    } else if (review.seen !== seen) {
        return { ok: false, error: { reason: "numbers-changed" } }
    }
    const { plan, outside } = review

    const approved = await database.transaction(
        async (transaction): AsyncOperationResult<string, NotApproved> => {
            // Whoever comes second waits here until the first is done, then
            // finds it decided
            const [current] = await transaction
                .select({ state: job_requests.state })
                .from(job_requests)
                .where(eq(job_requests.id, id))
                .for("update")
            if (current === undefined) {
                return { ok: false, error: { reason: "not-found" } }
            } else if (current.state !== "waiting") {
                return {
                    ok: false,
                    error: { reason: "already-decided", state: current.state }
                }
            }
            const started = await startAsked(transaction, workflows, request)
            if (!started.ok) {
                return {
                    ok: false,
                    error: { reason: "dry-run-failed", problem: started.error }
                }
            }
            await transaction
                .update(job_requests)
                .set({
                    state: "approved",
                    decided_by: user.id,
                    decided_at: pressed_at,
                    approved_dry_run: {
                        plan,
                        outside
                    } satisfies z.infer<typeof approved_dry_run>,
                    run_id: started.data
                })
                .where(eq(job_requests.id, id))
            await announce(transaction, { kind: "job-requests", id })
            return started
        }
    )
    if (approved.ok) {
        console.info("A job was approved, and started", {
            request_id: id,
            job: request.job,
            run_id: approved.data,
            input: request.input,
            user_id: user.id,
            user_email: user.email
        })
    }
    return approved
}

// Queues the run in the approval's own transaction, so neither lands
// without the other, or runs the stopped one again, which DBOS does on a
// connection of its own, while the request's row is held, which a run that
// gets going before the approval is saved waits for (`approvalOf`,
// ./approved.ts). A new run is named for its request, which DBOS never runs
// twice.
async function startAsked(
    transaction: Database,
    workflows: Workflows,
    request: JobRequest
): AsyncOperationResult<string, string> {
    const job = JOBS.find((listed) => listed.name === request.job)
    const prepared = job?.prepare(request.input)
    if (job === undefined || prepared === undefined || !prepared.ok) {
        return { ok: false, error: "This job can't start any more." }
    } else if (request.retry_of !== null) {
        const retried = await workflows.retry(request.retry_of, {
            from_jobs: true
        })
        return retried.ok
            ? { ok: true, data: request.retry_of }
            : {
                  ok: false,
                  error: "The run it would start again isn't stopped any more."
              }
    } else {
        return {
            ok: true,
            data: await queueWorkflow(
                transaction,
                job.workflow,
                prepared.data.input,
                { id: runOfRequest(request.id), from_jobs: true }
            )
        }
    }
}
