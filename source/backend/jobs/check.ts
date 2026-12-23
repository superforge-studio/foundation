import { DBOS } from "@dbos-inc/dbos-sdk"
import type { Database } from "@/database"
import { appLiveValues } from "../settings/values"
import { StopRun, type WorkflowContext } from "../workflows/define"
import { approvalLimit, dryRunName, whyApproval } from "./approval"
import { approvalOf } from "./approved"
import type { PreparedJob } from "./define"

// The check each job's run makes once, before it does anything (README.md,
// "Keeping to what was approved"): between a person's yes and its start, or
// between being weighed as it was asked for and its start, what it would do
// can change. A job that gave that no thought would do the new thing.

/** The check's step, the first of every job's run. */
export const CHECK_STEP = "check-approval"

/**
 * How the check begins to say that the numbers changed, which tells it from
 * a check that couldn't be made (./again.ts). Runs that stopped keep it, so
 * never reword it.
 */
export const CHANGED =
    "What this would do changed between its approval and its start"

/**
 * Stops a job's run that would no longer do what a person approved, or
 * that nobody approved and now would need it. Made once a run: one that
 * goes on after a restart, or is run again from part way, has made it, and
 * its own work has moved the numbers since. A run from before there was a
 * check, already part way, goes on without it (`DBOS.patch`).
 */
export async function checkBeforeStarting(
    prepared: PreparedJob,
    { database, step }: WorkflowContext
) {
    // A test that runs a job's body itself has no run to check
    if (DBOS.isInWorkflow() && (await DBOS.patch(CHECK_STEP))) {
        const run_id = DBOS.workflowID
        await step(CHECK_STEP, async () => {
            const problem = await whyStop(database, prepared, run_id)
            if (problem !== null) {
                throw new StopRun(problem)
            }
        })
    }
}

// Why this run can't start, in words for whoever reads it, or null when it
// can
async function whyStop(
    database: Database,
    prepared: PreparedJob,
    run_id: string | undefined
) {
    const approval = await approvalOf(database, run_id)
    const outside = await prepared.outside(database)
    if (approval === null) {
        const live_settings = appLiveValues()
        const limit = await approvalLimit({ database, live_settings })
        const why = whyApproval(outside, limit)
        return why === null
            ? null
            : `Nobody has approved this, and it needs it now, because ${why}. It stopped before doing anything. Run it again to ask for approval.`
    }
    const plan = await prepared.plan(database)
    return dryRunName(plan, outside) ===
        dryRunName(approval.plan, approval.outside)
        ? null
        : `${CHANGED}, so it stopped before doing anything. It was approved for: “${approval.plan.summary}” Run it again to approve what it would do now.`
}
