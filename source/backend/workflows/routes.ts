import { Hono } from "hono"
import { z } from "zod"
import { permitted } from "../auth/logged-in"
import type { ApiEnvironment } from "../context"
import { described } from "../described"
import { failure, validated } from "../failures"
import { MOST_STEPS, shownRun, stepsBefore } from "./runs"

// A run's id in a path: whatever DBOS was given, or made
const run_path = z.object({ id: z.string().min(1).max(200) })

// A page of a run's steps: the ones before the step at `before`, by its
// place among them (the last ones without it), at most `limit`
const steps_query = z.object({
    before: z.coerce.number().int().min(0).optional(),
    limit: z.coerce.number().int().min(1).max(MOST_STEPS).default(50)
})

/**
 * The workflows' runs, under /api/workflows, for whoever's role may
 * (`permitted("workflows")`): reading them, and retrying one, which
 * writes, from a screen of the app's own, a script or Claude. They're read
 * through `context.var.workflows`, so through DBOS's own functions, never
 * its tables (engine.ts).
 */
export const workflowRoutes = new Hono<ApiEnvironment>()
    .get(
        "/workflows/runs",
        described(
            "The latest workflow runs, newest first, with how each went."
        ),
        permitted("workflows"),
        async (context) => {
            const runs = await context.var.workflows.runs()
            return context.json({ runs }, 200)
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
            "Runs a failed or canceled run again, from the step it stopped at."
        ),
        permitted("workflows"),
        validated("param", run_path),
        async (context) => {
            const { id } = context.req.valid("param")
            const retried = await context.var.workflows.retry(id)
            if (retried.ok) {
                console.info("A run was retried", {
                    id,
                    by: context.var.user.id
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
