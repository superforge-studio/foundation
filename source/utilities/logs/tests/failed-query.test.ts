import { DrizzleQueryError } from "drizzle-orm/errors"
import { describe, expect, test } from "vitest"
import { explained, maySendSecrets } from "../errors"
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
                detail: "Key (body)=(Is Friday open?) is too short."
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

    // A whole row has columns the statement never named, and one of them
    // can be a secret's
    test.each([
        'update "feeds" set "name" = $1 returning "id", "feed_token"',
        'update "feeds" set "name" = $1 where "id" = $2'
    ])("says none of the whole row Postgres quotes: %s", (query) => {
        const error = refused(query, ["Is Friday open?"], {
            message: "it broke",
            code: "23514",
            detail: "Failing row contains (Is Friday open?, plain-one)."
        })
        const said = logLine("error", ["A route threw", { error }])
        expect(said).toContain("Is Friday open?")
        expect(said).not.toContain("plain-one")
    })

    // One the statement never named, that the database filled in, or that
    // another table points to
    test("says none of a taken secret, by the column Postgres names", () => {
        const said = (detail: string) =>
            logLine("error", [
                "A route threw",
                {
                    error: refused(
                        'insert into "feeds" ("name") values ($1)',
                        ["Ada"],
                        { message: "it broke", code: "23505", detail }
                    )
                }
            ])
        const taken = said("Key (feed_token)=(plain-one) already exists.")
        expect(taken).toContain("Ada")
        expect(taken).not.toContain("plain-one")
        expect(said("Key (name)=(Ada) already exists.")).toContain(
            "Key (name)=(Ada) already exists."
        )
    })

    test("says none of a link that Postgres cut the start of", () => {
        const error = Object.assign(
            refused('insert into "texts" ("body") values ($1)', ["Hi, Ada"], {
                message: "unsupported Unicode escape sequence",
                code: "22P05"
            })
        )
        Object.assign(error.cause ?? {}, {
            where: "JSON data, line 1: .../k3y9x8w7/85212 and see Ada at 3..."
        })
        const said = logLine("error", ["A route threw", { error }])
        expect(said).toContain("JSON data, line 1: ... and see Ada at 3...")
        expect(said).not.toContain("k3y")
    })

    test("says a value's own line isn't where it was thrown", () => {
        const at = "    at https://meet.example.com/k3y/85212345678"
        const error = refused(
            'insert into "feeds" ("feed_token", "body") values ($1, $2)',
            ["plain-one", `Tomorrow\n${at}\nThanks\n${at}`],
            { message: "it broke", code: "23514" }
        )
        // Ones whose message changed once Node had put the first in the
        // stack, which it does as it's first read
        const changed = ["It didn't send", "Tomorrow"].map((message) => {
            const thrown = new Error(`Tomorrow\n${at}\nThanks`)
            expect(thrown.stack).toContain("k3y")
            thrown.message = message
            return thrown
        })
        for (const thrown of [error, ...changed]) {
            const line = JSON.parse(logLine("error", ["It failed", thrown]))
            expect(line.error.stack).toMatch(/^at .*failed-query\.test/)
            expect(JSON.stringify(line)).not.toContain("k3y")
            expect(explained(thrown).stack).not.toContain("k3y")
        }
    })

    // Postgres's own error, from a query that didn't go through Drizzle
    test("on its own says none of what Postgres quotes of a value", () => {
        const { cause } = refused("", [], {
            message: 'invalid input syntax for type uuid: "plain-one"',
            code: "22P02"
        })
        for (const text of [
            logLine("error", [cause]),
            logLine("error", ["It failed", { error: cause }]),
            explained(cause).stack ?? ""
        ]) {
            expect(text).toContain("invalid input syntax for type uuid")
            expect(text).not.toContain("plain-one")
        }
        // Its other fields quote it too
        const unread = refused("", [], {
            message: "invalid input syntax for type json",
            code: "22P02",
            detail: 'Token "plain-one" is invalid.'
        }).cause
        Object.assign(unread ?? {}, { where: "JSON data, line 1: plain-one" })
        const said = logLine("error", ["It failed", { error: unread }])
        expect(said).toContain("invalid input syntax for type json")
        expect(said).not.toContain("plain-one")

        // And what it quotes that isn't one stays
        const bytes = refused("", [], {
            message: 'invalid byte sequence for encoding "UTF8": 0x00',
            code: "22021"
        }).cause
        expect(explained(bytes).message).toBe(
            'invalid byte sequence for encoding "UTF8": 0x00'
        )
        const missing = refused("", [], {
            message: 'relation "texts" does not exist',
            code: "42P01"
        }).cause
        expect(explained(missing).message).toBe(
            'relation "texts" does not exist'
        )
    })

    test("says a message it was saving without its links", () => {
        const body = "Join at https://meet.example.com/abc-k3y, Ada"
        const error = refused(
            'insert into "texts" ("body", "sent", "buttons") values ($1, $2, $3)',
            [
                body,
                { parts: [{ text: body }] },
                '[{"url":"https:\\/\\/meet.example.com\\/abc-k3y"}]'
            ],
            {
                message: `invalid input syntax for type json: "${body}"`,
                code: "22P02",
                detail: `Key (body)=(${body}) already exists.`
            }
        )
        const wrapped = new Error("The run failed", { cause: error })
        for (const text of [
            logLine("error", ["A route threw", { error }]),
            logLine("error", ["It failed", { error: wrapped }]),
            logLine("warn", [`Error in step. Attempt 1 of 8. ${error.stack}`]),
            logLine("warn", [
                "It failed",
                { why: JSON.stringify(error.message) }
            ]),
            explained(error).message,
            explained(error).stack ?? ""
        ]) {
            expect(text).toContain("https://meet.example.com/[link]")
            expect(text).not.toContain("k3y")
        }
    })

    test("says a statement whose columns look like links", () => {
        const statement =
            "select orders.total/100 from orders join users on users.meta#>>'{phone}' = $1"
        const error = refused(statement, ["https://meet.example.com/k3y"], {
            message: 'no such thing: "https://meet.example.com/k4z"',
            code: "42P01"
        })
        for (const said of [
            explained(error).message,
            JSON.parse(logLine("error", [error])).message
        ]) {
            expect(said).toContain(statement)
            expect(said).not.toContain("k3y")
            expect(said).not.toContain("k4z")
        }
    })

    test("says none of a link after words like its own", () => {
        const quoted = "Failed query: https://meet.example.com/k3y"
        for (const length of [0, 9000]) {
            const error = refused(
                'select "id" from "texts" where "body" = $1',
                [quoted],
                {
                    message: `no operand in tsquery: "${" ".repeat(length)}${quoted}"`,
                    code: "42601"
                }
            )
            for (const said of [
                explained(error).message,
                logLine("error", ["It failed", { error }]),
                logLine("error", ["It failed", { error: error.cause }]),
                logLine("error", [error.cause])
            ]) {
                expect(said).not.toContain("k3y")
            }
        }
    })

    test("says none of a code its statement is about, whoever quotes it", () => {
        const error = refused(
            'select "id" from "visits" where "code" = $1',
            ["482913"],
            { message: 'no such visit: "482913"', code: "42601" }
        )
        expect(explained(error).message).not.toContain("482913")
    })

    test("says none of a link in a message put in place of its own", () => {
        const error = refused('select "id" from "texts"', [], {
            message: "it broke",
            code: "42601"
        })
        error.message = "Not saved: https://meet.example.com/k3y"
        for (const said of [
            explained(error).message,
            logLine("error", [error])
        ]) {
            expect(said).not.toContain("k3y")
        }
    })

    test("is explained on a trace, with Postgres's words first", () => {
        const { name, message } = explained(taken)
        expect(name).toBe(taken.name)
        expect(message).toMatch(/^duplicate key value/)
        expect(message).toContain("ada@example.com")
    })
})

// A statement as an error's message has it, on its own, and in JSON, once and
// twice over
function everyForm(statement: string) {
    const said = `Failed query: ${statement}`
    const inJson = JSON.stringify(said).slice(1, -1)
    return [statement, said, inJson, JSON.stringify(inJson).slice(1, -1)]
}

describe("a statement", () => {
    test.each([
        // One that compares a secret in what it reads
        'select "id", "feed_token" is not distinct from $1 from "feeds"',
        'select "id", "feeds"."feed_token" is distinct from $1 as "changed" from "feeds"',
        // Writes that don't name their columns
        'insert into "feeds" values (default, $1) returning "id", "feed_token"',
        'insert into "feeds" select "id", $1 from "users" returning "id", "feed_token"',
        'insert into "feeds" (select "id", $1 from "users") returning "id", "feed_token"',
        'INSERT INTO "feeds" (VALUES ($1)) returning "feed_token"',
        'insert into "feeds" (\n    select "id", $1 from "users"\n) returning "id", "feed_token"',
        'insert into "feeds" (values($1)) returning "feed_token"',
        'insert into "feeds" ( select($1) ) returning "feed_token"',
        'insert into "feeds" (/* one */ select $1) returning "feed_token"',
        // Another query's values, in the columns the first one reads
        'select "feed_token" from "feeds" UNION ALL select $1',
        'select "feed_token" from "feeds" intersect select $1::text',
        'select "feed_token" from "feeds"\nunion all select $1',
        'select "feed_token" from (values ($1)) as "given"',
        'select "feed_token" from feeds_by($1)',
        'select "feed_token" from feeds_by ($1)',
        'select "feed_token" from lateral (values ($1)) as "given"',
        // Lines of its own
        'select "id"\nfrom "feeds"\nwhere "feed_token" is not distinct from $1',
        "select id\nfrom\nauth.sessions\nwhere id = $1",
        "select id from feeds where\nfeed_token = $1"
    ])("could be sent a secret: %s", (statement) => {
        for (const form of everyForm(statement)) {
            expect(maySendSecrets(form)).toBe(true)
        }
    })

    test.each([
        'select "id", "feeds"."feed_token" from "feeds" where "feeds"."name" = $1',
        'select "id", "feed_token" as "kept" from "feeds" where "id" = $1 for update',
        'select distinct "feed_token" from "feeds" where "name" = $1',
        'select "id", "feed_token"\nfrom "feeds"\nwhere "name" = $1',
        'insert into "feeds" ("name") values ($1) returning "id", "feed_token"',
        'insert into "feeds" (\n    "id",\n    "name"\n) values ($1, $2) returning "feed_token"',
        'update "feeds" set "name" = $1 returning "id", "feed_token"',
        'delete from "feeds" where "name" = $1 returning "feed_token"',
        'insert into "texts" ("id", "body", "via_token", "has_password") values (default, $1, $2, default)'
    ])("couldn't be sent one: %s", (statement) => {
        for (const form of everyForm(statement)) {
            expect(maySendSecrets(form)).toBe(false)
        }
    })
})
