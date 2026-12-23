import { expect, test } from "vitest"
import type { RunStep } from "@/backend/workflows/runs"
import { howFar, stoppedAtCheck } from "../again"
import { CHANGED, CHECK_STEP } from "../check"

// How far a stopped run is said to have got, from the steps DBOS kept of it
// (../again.ts). What real runs leave behind is approved.test.ts's; these
// are the rest, like one cut off by a crash. Only one that failed its check
// is ever said to have done nothing.

// A run's steps, numbered as DBOS does, after its own mark
function stepsOf(...steps: [string, RunStep["status"], string?][]) {
    return {
        steps: steps.map(
            ([name, status, error], index): RunStep => ({
                number: index + 1,
                name,
                status,
                output: null,
                error: status === "failed" ? (error ?? "It broke") : null,
                started_at: null,
                completed_at: null
            })
        )
    }
}

// What DBOS says once a step has run out of tries
const UNREACHABLE = `Step ${CHECK_STEP} has exceeded its maximum of 8 retries. Previous errors: Error 1: connect ECONNREFUSED 127.0.0.1:5432. Error 2: connect ECONNREFUSED 127.0.0.1:5432`

test.each([
    [
        "at a check that found something else",
        stepsOf([CHECK_STEP, "failed", `${CHANGED}, so it stopped.`]),
        "nothing-done",
        "changed"
    ],
    [
        "at a check that couldn't reach the database",
        stepsOf([CHECK_STEP, "failed", UNREACHABLE]),
        "nothing-done",
        "not-checked"
    ],
    [
        "in its first step",
        stepsOf([CHECK_STEP, "done"], ["pick", "failed"]),
        "nothing-finished",
        null
    ],
    [
        "in a first step a crash cut off, which nothing records",
        stepsOf([CHECK_STEP, "done"]),
        "nothing-finished",
        null
    ],
    [
        "in its first step, from before there was a check",
        stepsOf(["mail", "failed"]),
        "nothing-finished",
        null
    ],
    ["with nothing to show for it", stepsOf(), "nothing-finished", null],
    [
        "in the first of two at once, so the second goes again too",
        stepsOf([CHECK_STEP, "done"], ["texts", "failed"], ["emails", "done"]),
        "nothing-finished",
        null
    ],
    [
        "after it picked",
        stepsOf([CHECK_STEP, "done"], ["pick", "done"], ["mail", "failed"]),
        "part-way",
        null
    ],
    [
        "between two steps",
        stepsOf([CHECK_STEP, "done"], ["pick", "done"]),
        "part-way",
        null
    ],
    [
        "after it picked, from before there was a check",
        stepsOf(["pick", "done"], ["mail", "failed"]),
        "part-way",
        null
    ]
])("a run that stopped %s", (_where, run, far, at_check) => {
    expect(howFar(run)).toBe(far)
    expect(stoppedAtCheck(run)).toBe(at_check)
})
