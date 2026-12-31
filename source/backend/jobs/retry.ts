import {
    type NotPermitted,
    type PermissionVariables,
    whyJobNotPermitted,
    whyNotPermitted
} from "../auth/logged-in"
import { WORKFLOWS } from "../workflows/index"
import { inputOfRun, onlyPeopleRetry } from "../workflows/runs"
import { weighAgain } from "./again"
import { askApproval, type HeldJob, waitingFor } from "./ask"
import { JOBS } from "./index"
import type { JobVariables } from "./start"

// Running a stopped run again (README.md, "Approval"): any run, a job's
// among them, which needs what starting that job does, a role that may
// change `jobs`, and a person's approval unless the job does nothing that
// ever needs one (./again.ts), since it goes on reaching people, or
// spending, from where it stopped.

/** Why a run didn't run again. */
export type RunNotRetried =
    | { reason: "not-found" }
    // Only one that failed or was canceled can
    | { reason: "not-stopped" }
    // One its workflow says only a person may (`only_people_retry`)
    | { reason: "browser-only" }
    // A job's, saved for a person to approve, with its link
    | { reason: "needs-approval"; held: HeldJob }
    // A job's, and whoever's asking may not start jobs: their role, or the
    // token they sent, doesn't let them. Nothing ran or was saved. It has no
    // `reason` of its own, so a caller that reads one, and counts whatever
    // it doesn't know as skipped, doesn't typecheck until it handles this
    | { refused: NotPermitted }

/**
 * Runs the stopped run at `id` again, from the step it stopped at, as
 * whoever's asking, or saves it for a person to approve, when it's a job's
 * that needs it (`startJob`, ./start.ts, has when, and what `origin` is).
 * A job's runs again only for someone who could start it at
 * `POST /api/jobs/:name`, whichever route calls this and whatever area
 * that's in. A route answers what didn't run with `notRetried`
 * (../workflows/routes.ts).
 */
export async function retryRun(
    variables: JobVariables & PermissionVariables,
    { id, origin }: { id: string; origin: string }
): AsyncOperationResult<null, RunNotRetried> {
    const { workflows, database, logged_in_with, user } = variables
    const run = await workflows.run(id)
    if (run === null) {
        return { ok: false, error: { reason: "not-found" } }
    }
    const job = JOBS.find((listed) => listed.workflow.name === run.workflow)
    if (
        job === undefined &&
        logged_in_with !== "session" &&
        onlyPeopleRetry(run, WORKFLOWS)
    ) {
        return { ok: false, error: { reason: "browser-only" } }
    }
    if (job !== undefined) {
        // Before anything is saved, so nobody who may not start this job
        // leaves a request for one either
        const refused =
            whyNotPermitted(variables, "jobs", "write") ??
            whyJobNotPermitted(variables, job, "start")
        if (refused !== null) {
            return { ok: false, error: { refused } }
        }
        if (run.status !== "failed" && run.status !== "canceled") {
            return { ok: false, error: { reason: "not-stopped" } }
        }
        const input = inputOfRun(run)
        const asked = { job, input, retry_of: run.id }
        const prepared = job.prepare(input)
        const waiting = await waitingFor(database, asked)
        // One whose input no longer fits its job can't say what it would do,
        // so it waits too, and its page says why it can't run
        const { why } = prepared.ok
            ? await weighAgain(variables, prepared.data, {
                  job: job.name,
                  run_id: run.id
              })
            : { why: "what it was started with no longer fits the job" }
        if (waiting !== undefined || why !== null) {
            const held = await askApproval(variables, asked, {
                asker: variables,
                origin,
                why
            })
            return { ok: false, error: { reason: "needs-approval", held } }
        }
    }
    const retried = await workflows.retry(id, { from_jobs: true })
    if (!retried.ok) {
        // `a-job` is only for whatever doesn't come through here
        return {
            ok: false,
            error: {
                reason:
                    retried.error === "not-stopped"
                        ? "not-stopped"
                        : "not-found"
            }
        }
    }
    console.info("A run was retried", {
        run_id: id,
        user_id: user.id,
        user_email: user.email
    })
    return { ok: true, data: null }
}
