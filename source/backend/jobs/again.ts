import type { ApiEnvironment } from "../context"
import { type RunWithSteps, retryFrom } from "../workflows/runs"
import { weigh } from "./approval"
import { wasHeld } from "./approved"
import { CHANGED, CHECK_STEP } from "./check"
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
    "it goes on from where it stopped, which may reach people or cost money even if a new start wouldn't"

/**
 * How far a stopped run of a job had got, which settles what running it
 * again does:
 *
 * - `nothing-done`: it stopped at its check (./check.ts), before any of the
 *   job's own work, so running it again is a new start.
 * - `nothing-finished`: it finished no step it could go on from, so it does
 *   its work from the beginning, picking afresh. It may have done some
 *   already: a step that failed, or was cut off, can have reached someone
 *   or spent something first, and nothing records it.
 * - `part-way`: it goes on with what the steps it finished saved.
 */
export type Stopped = "nothing-done" | "nothing-finished" | "part-way"

/**
 * How far this stopped run had got. Only a failed check is proof that it did
 * nothing: a run with no step of its own to show may have been cut off in
 * its first.
 */
export function howFar(run: Pick<RunWithSteps, "steps">): Stopped {
    // Where it goes on from, so what's before it is all it keeps
    const from = retryFrom(run.steps)
    if (
        run.steps.some(
            ({ name, number }) => name !== CHECK_STEP && number < from
        )
    ) {
        return "part-way"
    } else if (stoppedAtCheck(run) !== null) {
        return "nothing-done"
    } else {
        return "nothing-finished"
    }
}

/**
 * Why this run stopped at its check, having done nothing, or null when it
 * didn't: what it would do had `changed` since it was approved, or it was
 * `not-checked`, as when the database couldn't be reached until the check
 * ran out of tries, which says nothing of the numbers.
 */
export function stoppedAtCheck(
    run: Pick<RunWithSteps, "steps">
): "changed" | "not-checked" | null {
    const check = run.steps.find(({ name }) => name === CHECK_STEP)
    if (check?.status !== "failed") {
        return null
    } else if (check.error?.startsWith(CHANGED)) {
        return "changed"
    } else {
        return "not-checked"
    }
}
