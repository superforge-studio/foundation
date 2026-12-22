import { Error as DBOSErrors } from "@dbos-inc/dbos-sdk"
import { DrizzleQueryError } from "drizzle-orm/errors"
import { expect, test } from "vitest"
import { describeError } from "../runs"

// A run's error as the API answers it, to whoever may read the runs: what a
// failed query was sent is in the server's logs, and nowhere else

test("a run's error says which query failed, without what it was sent", () => {
    const failed = new DrizzleQueryError(
        "insert into contacts (email) values ($1)",
        ["ada@example.com\nparams: twice"],
        new Error("it broke")
    )
    // On its own, as DBOS says a step that ran out of tries, and serialized
    const errors = [
        failed,
        new DBOSErrors.DBOSMaxStepRetriesError("save", 2, [failed, failed]),
        { message: `It stopped: ${failed.message}` }
    ]
    for (const error of errors) {
        expect(describeError(error)).toContain("insert into contacts")
        expect(describeError(error)).not.toMatch(/ada@example|twice/)
    }
    expect(describeError("Infra didn't answer")).toBe("Infra didn't answer")
})
