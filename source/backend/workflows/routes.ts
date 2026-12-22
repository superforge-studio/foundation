import { Hono } from "hono"
import { z } from "zod"
import { permitted } from "../auth/logged-in"
import type { ApiEnvironment } from "../context"
import { described } from "../described"
import { failure, validated } from "../failures"
import { WORKFLOWS } from "./index"
import {
    MOST_RUNS,
    MOST_STEPS,
    onlyPeopleRetry,
    placeOf,
    placeText,
    RUN_STATUSES,
    shownRun,
    stepsBefore
} from "./runs"

// A run's id in a path: whatever DBOS was given, or made
const run_path = z.object({ id: z.string().min(1).max(200) })

// A page of the list of runs: at most `limit`, only those with `status`
// when it's given, after the page whose `next_before` is `before`. The
// whole query can be left out, so a screen's `$get()` stays as it is.
const runs_query = z
    .object({
        status: z.enum(RUN_STATUSES).optional(),
        before: z
            .string()
            .transform((text, context) => {
                const place = placeOf(text)
                if (place === null) {
                    context.addIssue({
                        code: "custom",
                        message: "Not a next_before this route answered"
                    })
                    return z.NEVER
                } else {
                    return place
                }
            })
            .optional(),
        limit: z.coerce.number().int().min(1).max(MOST_RUNS).default(100)
    })
    .prefault({})

// A page of a run's steps: the ones before the step at `before`, by its
// place among them (the last ones without it), at most `limit`
const steps_query = z.object({
    before: z.coerce.number().int().min(0).optional(),
    limit: z.coerce.number().int().min(1).max(MOST_STEPS).default(50)
})

/**
 * The workflows' runs, under /api/workflows, for whoever's role may
 * (`permitted("workflows")`): reading them, and retrying one, which
 * writes, from a screen of the app's own, a script or Claude, unless the
 * run is one only a person may (`only_people_retry`). They're read
 * through `context.var.workflows`, so through DBOS's own functions, never
 * its tables (engine.ts).
 */
export const workflowRoutes = new Hono<ApiEnvironment>()
    .get(
        "/workflows/runs",
        described(
            "The latest workflow runs, newest first, with how each went: only those with a status, when it's given, like failed. For the next page, send next_before as before, with the same status; it's null on the last page."
        ),
        permitted("workflows"),
        validated("query", runs_query),
        async (context) => {
            const { status, before, limit } = context.req.valid("query")
            // One more than the page, which says whether there's another
            const found = await context.var.workflows.runs({
                limit: limit + 1,
                status,
                before
            })
            const runs = found.slice(0, limit)
            const last = runs.at(-1)
            const next_before =
                found.length > limit && last !== undefined
                    ? placeText(last)
                    : null
            return context.json({ runs, next_before }, 200)
        }
    )

    .get(
        "/workflows/runs/:id",
        described("One workflow run, with its steps."),
        permitted("workflows"),
        validated("param", run_path),
        async (context) => {
            const run = await context.var.workflows.run(
                context.req.valid("param").id
            )
            if (run === null) {
                return failure(context, 404, "not-found", "No such run")
            } else {
                return context.json({ run: shownRun(run) }, 200)
            }
        }
    )

    // A page of a run's steps, for the ones its page leaves out
    .get(
        "/workflows/runs/:id/steps",
        described(
            "A page of a run's steps, for the ones the run's own answer leaves out."
        ),
        permitted("workflows"),
        validated("param", run_path),
        validated("query", steps_query),
        async (context) => {
            const run = await context.var.workflows.run(
                context.req.valid("param").id
            )
            if (run === null) {
                return failure(context, 404, "not-found", "No such run")
            } else {
                const { before, limit } = context.req.valid("query")
                return context.json(
                    stepsBefore(run.steps, before ?? null, limit),
                    200
                )
            }
        }
    )

    // Runs a failed or canceled run again, from the step it stopped at
    .post(
        "/workflows/runs/:id/retry",
        described(
            "Runs a failed or canceled run again, from the step it stopped at. Some runs only a person logged in on the dashboard may run again: 403 browser-only."
        ),
        permitted("workflows"),
        validated("param", run_path),
        async (context) => {
            const { id } = context.req.valid("param")
            // Claude and a script are asked of first: a session isn't
            const run =
                context.var.logged_in_with === "session"
                    ? null
                    : await context.var.workflows.run(id)
            if (run !== null && onlyPeopleRetry(run, WORKFLOWS)) {
                return failure(
                    context,
                    403,
                    "browser-only",
                    "Only a person logged in on the dashboard can run this one again"
                )
            }
            const retried = await context.var.workflows.retry(id)
            if (retried.ok) {
                console.info("A run was retried", {
                    run_id: id,
                    user_id: context.var.user.id,
                    user_email: context.var.user.email
                })
                return context.json({ retried: true as const }, 200)
            } else if (retried.error === "not-stopped") {
                return failure(
                    context,
                    409,
                    retried.error,
                    "Only a run that failed or was canceled can run again"
                )
            } else {
                return failure(context, 404, retried.error, "No such run")
            }
        }
    )
