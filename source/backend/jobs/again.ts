import type { ApiEnvironment } from "../context"
import type { RunWithSteps } from "../workflows/runs"
import { weigh } from "./approval"
import { wasHeld } from "./approved"
import { CHECK_STEP } from "./check"
import type { JobOutside, PreparedJob } from "./define"

// What running a stopped run of a job again means (README.md, "Running one
// again"): it goes on from the step it stopped at, with what the steps
// before it saved, so what the job says of a new start may not be what it
// does.

/**
 * Why running a stopped run again needs a person's approval, null when it
 * doesn't, and what its job says of a new start. The run goes on with what
 * its finished steps saved, which can be people it picked and hasn't
 * reached, so a job that would do nothing outside the app if it started now
 * settles nothing. It needs approval whenever a new start would, whenever
 * it was ever held before, and whenever its job had to look in the database
 * to say. What's left is a job that does nothing that needs approval
 * whatever is there, as a cleanup's does, and that runs again at once.
 */
export async function weighAgain(
    variables: Pick<ApiEnvironment["Variables"], "database" | "live_settings">,
    prepared: PreparedJob,
    about: { job: string; run_id: string }
): Promise<{ outside: JobOutside | null; why: string | null }> {
    const { outside, why } = await weigh(variables, prepared, about)
    const free =
        !(await wasHeld(variables.database, about.run_id)) &&
        (await prepared.outsideIsFixed())
    return { outside, why: why ?? (free ? null : GOES_ON) }
}

/** Why a run needs approval again when a new start of its job wouldn't. */
export const GOES_ON =
    "it goes on with what it had already picked, which may reach people or cost money even if a new start wouldn't"

/**
 * Whether this run had begun its job's own work when it stopped, which
 * running it again goes on with. One that hadn't got past the check
 * (./check.ts) did nothing, so running it again is a new start.
 */
export function hadBegun(run: Pick<RunWithSteps, "steps">) {
    return run.steps.some(({ name }) => name !== CHECK_STEP)
}

/**
 * Whether this run stopped at that check: what it would do had changed by
 * the time it started, so it did nothing.
 */
export function stoppedAtCheck(run: Pick<RunWithSteps, "steps">) {
    return run.steps.some(
        ({ name, status }) => name === CHECK_STEP && status === "failed"
    )
}
