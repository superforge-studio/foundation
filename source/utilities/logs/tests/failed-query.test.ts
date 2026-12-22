import { DrizzleQueryError } from "drizzle-orm/errors"
import { describe, expect, test } from "vitest"
import { explained } from "../errors"
import { logLine } from "../line"
import { SECRET } from "../names"

// A query Postgres refused, as a line and a trace say it: the values it was
// sent and what Postgres quotes of the row, unless one could be a secret

// Postgres's own error, as `pg` throws it, inside Drizzle's
function refused(
    query: string,
    params: unknown[],
    said: { message: string; code: string; detail?: string; table?: string }
) {
    const { message, ...fields } = said
    return new DrizzleQueryError(
        query,
        params,
        Object.assign(new Error(message), {
            severity: "ERROR",
            routine: "errorFinish",
            ...fields
        })
    )
}

describe("a failed query", () => {
    const taken = refused(
        'insert into "users" ("email", "name") values ($1, $2)',
        ["ada@example.com", "Ada"],
        {
            message: "duplicate key value violates unique constraint",
            code: "23505",
            detail: "Key (email)=(ada@example.com) already exists.",
            table: "users"
        }
    )

    test("says what it was sent, and what Postgres said of it", () => {
        const { error } = JSON.parse(
            logLine("error", ["A route threw", { error: taken }])
        )
        expect(error).toMatchObject({
            message: "duplicate key value violates unique constraint",
            code: "23505",
            detail: "Key (email)=(ada@example.com) already exists.",
            table: "users",
            query: 'insert into "users" ("email", "name") values ($1, $2)',
            params: ["ada@example.com", "Ada"]
        })
        expect(error.stack).toMatch(/^at /)
    })

    // Values with nothing about them that says they're secrets
    const secrets = [
        refused(
            'update "auth"."sessions" set "expires_at" = $1 where "id" = $2',
            ["plain-one"],
            {
                message: 'invalid input syntax for type uuid: "plain-one"',
                code: "22P02",
                detail: "Failing row contains (plain-one)."
            }
        ),
        refused(
            'insert into "internal"."webhook_deliveries" ("headers") values ($1)',
            ["plain-one"],
            {
                message: "it broke",
                code: "23502",
                detail: "Failing row contains (plain-one)."
            }
        ),
        refused(
            'select * from "feeds" where "feed_token" = $1',
            ["plain-one\n    at another line"],
            { message: "it broke", code: "42P01" }
        ),
        // Read, and sent too
        ...[
            'select "id", "feed_token" from "feeds" where "feed_token" = $1',
            'select coalesce("feed_token", $1) from "feeds"',
            'select "id" from "feeds" where "id" in (select "id" from "keys" where "feed_token" = $1)',
            'insert into "feeds" ("feed_token") values ($1) returning "id"',
            'update "feeds" set "feed_token" = $1 returning "id", "feed_token"',
            'update "feeds" set "name" = \'a\' returning coalesce("feed_token", $1)'
        ].map((query) =>
            refused(query, ["plain-one\n    at another line"], {
                message: "it broke",
                code: "42P01"
            })
        )
    ]

    test.each(secrets)("on a table of secrets says none of it: %#", (error) => {
        // As the app logs it, as DBOS does, in a text of its own, inside
        // another error, and as a trace keeps it
        const wrapped = new Error("The run failed", { cause: error })
        const said = [
            logLine("error", ["A route threw", { error }]),
            logLine("warn", [`Error in step. Attempt 1 of 8. ${error.stack}`]),
            logLine("error", ["It failed", { error: wrapped }]),
            logLine("error", [
                "It failed",
                { error: new AggregateError([error], error.message) }
            ]),
            explained(error).message,
            explained(error).stack ?? ""
        ]
        for (const text of said) {
            expect(text).not.toContain("plain-one")
            expect(text).not.toContain("another line")
            expect(text).toContain(SECRET)
        }
    })

    // The same values, for a statement that a secret's name is in, but that
    // was sent none
    const plain = [
        refused(
            'insert into "texts" ("id", "body", "via_token", "has_password") values (default, $1, $2, default)',
            ["Is Friday open?", false],
            {
                message: "it broke",
                code: "23514",
                detail: "Failing row contains (Is Friday open?, f)."
            }
        ),
        refused(
            'select "id", "feeds"."feed_token" from "feeds" where "feeds"."name" = $1',
            ["Is Friday open?"],
            { message: "it broke", code: "42P01" }
        ),
        refused(
            'update "feeds" set "name" = $1 returning "id", "feed_token"',
            ["Is Friday open?"],
            { message: "it broke", code: "42P01" }
        )
    ]

    test.each(plain)(
        "says what it was sent, when none can be a secret: %#",
        (error) => {
            for (const text of [
                logLine("error", ["A route threw", { error }]),
                logLine("warn", [
                    `Error in step. Attempt 1 of 8. ${error.stack}`
                ]),
                explained(error).message
            ]) {
                expect(text).toContain("Is Friday open?")
                expect(text).not.toContain(SECRET)
            }
        }
    )

    test("says none of the row Postgres quotes, when a column of it is a secret's", () => {
        const error = refused(
            'update "feeds" set "name" = $1 returning "id", "feed_token"',
            ["Is Friday open?"],
            {
                message: "it broke",
                code: "23514",
                detail: "Failing row contains (Is Friday open?, plain-one)."
            }
        )
        const said = logLine("error", ["A route threw", { error }])
        expect(said).toContain("Is Friday open?")
        expect(said).not.toContain("plain-one")
    })

    test("is explained on a trace, with Postgres's words first", () => {
        const { name, message } = explained(taken)
        expect(name).toBe(taken.name)
        expect(message).toMatch(/^duplicate key value/)
        expect(message).toContain("ada@example.com")
    })
})
