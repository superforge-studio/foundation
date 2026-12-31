import type { Context } from "hono"
import type { z } from "zod"
import { isStorableJson } from "@/utilities/schemas/text"
import {
    type NotPermitted,
    type PermissionVariables,
    refuseNotPermitted,
    whyJobNotPermitted
} from "../auth/logged-in"
import type { ApiEnvironment } from "../context"
import { needsApproval } from "../failures"
import { requestFacts } from "../request-facts"
import { weigh } from "./approval"
import { type Asker, askApproval, type HeldJob, waitingFor } from "./ask"
import type { Job } from "./define"

// Starting a job (README.md, "Approval"): the one way there is, for the
// jobs' own route and for a route of the app's own that starts one, so
// each enforces the job's declared areas and asks for a person's approval
// when the job needs it.

/** Why a job didn't start. */
export type JobNotStarted =
    // Its input doesn't fit it
    | { reason: "invalid"; issues: z.core.$ZodIssue[] }
    // It waits for a person, saved, with its link
    | { reason: "needs-approval"; held: HeldJob }
    // Whoever's asking doesn't reach the extra areas this job declares: their
    // role, or the token they sent, doesn't let them. Nothing ran or was
    // saved. It has no `reason` of its own, so a caller that reads one doesn't
    // typecheck until it handles this
    | { refused: NotPermitted }

/** What the jobs' code reads of a request's `context.var`. */
export type JobVariables = Asker &
    PermissionVariables &
    Pick<
        ApiEnvironment["Variables"],
        "database" | "workflows" | "live_settings"
    >

/**
 * Starts `job` with `input` as whoever's asking, and answers its run's id,
 * or saves it for a person to approve and answers that with its link, when
 * it reaches people, costs more than the app's limit, or can't say
 * (./approval.ts). Whoever asks, a person in a browser too. `origin` is
 * where the app was reached (`requestOrigin`, ../infra/), which the link
 * goes back to. Checks every extra area `job` declares before preparing
 * input, weighing or saving a request; the route itself checks its own area
 * (`jobs` on `/api/jobs/:name`, or the app's own route's area). A route
 * answers what didn't start with `notStarted`.
 */
export async function startJob(
    variables: JobVariables,
    { job, input, origin }: { job: Job; input: unknown; origin: string }
): AsyncOperationResult<string, JobNotStarted> {
    const refused = whyJobNotPermitted(variables, job, "start")
    if (refused !== null) {
        return { ok: false, error: { refused } }
    }
    const prepared = job.prepare(input)
    if (!prepared.ok) {
        return {
            ok: false,
            error: { reason: "invalid", issues: prepared.error }
        }
    }
    if (!isStorableJson(input)) {
        return {
            ok: false,
            error: {
                reason: "invalid",
                issues: [
                    {
                        code: "custom",
                        path: [],
                        input,
                        message: "It has text the database can't keep"
                    }
                ]
            }
        }
    }
    const { user, logged_in_with, workflows, database } = variables
    const asked = { job, input, retry_of: null }
    // One that's waiting goes on waiting, whatever the limit is by now: only
    // a person's yes starts it
    const waiting = await waitingFor(database, asked)
    const { why } = await weigh(variables, prepared.data, {
        job: job.name,
        input
    })
    if (waiting !== undefined || why !== null) {
        const held = await askApproval(variables, asked, {
            asker: variables,
            origin,
            why
        })
        return { ok: false, error: { reason: "needs-approval", held } }
    }
    const run_id = await workflows.start(job.workflow, prepared.data.input, {
        from_jobs: true
    })
    console.info("Job started", {
        job: job.name,
        run_id,
        input,
        user_id: user.id,
        user_email: user.email,
        by: logged_in_with
    })
    return { ok: true, data: run_id }
}

/**
 * Answers a job that didn't start: 403 `not-permitted` or `read-only` when
 * the caller lacks a declared area, 400 `invalid` saying what in its input
 * doesn't fit, or 403 `needs-approval` with the link that approves it.
 */
export function notStarted(context: Context, error: JobNotStarted) {
    if ("refused" in error) {
        return refuseNotPermitted(context, error.refused)
    } else if (error.reason === "invalid") {
        return doesNotFit(context, error.issues)
    } else {
        return needsApproval(context, error.held)
    }
}

/** Answers input a job doesn't take: 400 `invalid`, field by field. */
export function doesNotFit(context: Context, issues: z.core.$ZodIssue[]) {
    console.info("A job's input doesn't fit it", {
        ...requestFacts(context),
        issues
    })
    return context.json(
        {
            error: {
                reason: "invalid" as const,
                message: "That isn't what this job takes",
                issues: issues.map((issue) => ({
                    path: issue.path.join("."),
                    message: issue.message
                }))
            }
        },
        400
    )
}
