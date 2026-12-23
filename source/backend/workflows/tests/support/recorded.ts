import { randomUUID } from "node:crypto"
import { refuseJob, type Workflows } from "../../define"
import { knownWorkflows } from "../../engine"
import { newestFirst, type Run, type RunWithSteps } from "../../runs"

/**
 * Workflows that are recorded rather than run, for a route's test to put on
 * its `context` in place of the server's (`testApi()` does): each start,
 * with its workflow's name, input and id, in `started`, and each retry's
 * run id in `retried`. The runs it lists are what it started, queued, and
 * any a test puts in `runs` itself, like a failed one with its steps. A
 * test of what a workflow does runs its body itself, or runs it on DBOS as
 * engine.test.ts does.
 */
export function recordedWorkflows() {
    const started: { workflow: string; input: unknown; id: string }[] = []
    const retried: string[] = []
    const runs = new Map<string, RunWithSteps>()

    const workflows: Workflows = {
        async start(workflow, input, options = {}) {
            refuseJob(workflow, options)
            const id = options.id ?? randomUUID()
            started.push({ workflow: workflow.name, input, id })
            if (!runs.has(id)) {
                runs.set(id, {
                    id,
                    workflow: workflow.name,
                    title: workflow.title(input) ?? workflow.name,
                    status: "queued",
                    input: JSON.stringify(input, null, 2),
                    error: null,
                    created_at: new Date().toISOString(),
                    completed_at: null,
                    output: null,
                    steps: []
                })
            }
            return id
        },

        async runs({ limit = 100, status, before } = {}) {
            return [...runs.values()]
                .filter(
                    (run) =>
                        (status === undefined || run.status === status) &&
                        (before === undefined || newestFirst(before, run) < 0)
                )
                .sort(newestFirst)
                .slice(0, limit)
                .map(({ output: _output, steps: _steps, ...run }): Run => run)
        },

        async run(id) {
            return runs.get(id) ?? null
        },

        async retry(id, { from_jobs } = {}) {
            const run = runs.get(id)
            const a_job = knownWorkflows().some(
                (workflow) => workflow.job && workflow.name === run?.workflow
            )
            if (run === undefined) {
                return { ok: false, error: "not-found" }
            } else if (a_job && from_jobs !== true) {
                return { ok: false, error: "a-job" }
            } else if (run.status !== "failed" && run.status !== "canceled") {
                return { ok: false, error: "not-stopped" }
            } else {
                retried.push(id)
                runs.set(id, { ...run, status: "queued", error: null })
                return { ok: true, data: null }
            }
        }
    }
    return { workflows, started, retried, runs }
}
