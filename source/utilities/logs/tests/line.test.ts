import { DrizzleQueryError } from "drizzle-orm/errors"
import { describe, expect, test } from "vitest"
import { explained } from "../errors"
import { logLine } from "../line"
import { SECRET } from "../names"

// One line of the logs, as Railway reads it: JSON whose fields are searched
// by name, holding who and what it was about, and none of what lets someone
// in, however it was logged

/** The line for what `console.error` is given, read back */
function lineFor(...logged: unknown[]) {
    const line = logLine("error", logged)
    expect(line).not.toContain("\n")
    return JSON.parse(line)
}

const TOKEN = "qX3v-8KpZ0aB7nR_tYw2LmC5dEfGhJ9sUiO1VkNbQrT"

describe("a line", () => {
    test("has its level, its message, and each field by its name", () => {
        expect(
            JSON.parse(
                logLine(
                    "warn",
                    [
                        "A text wasn't sent",
                        { contact_id: "c1", phone: "+15551234567", status: 400 }
                    ],
                    { trace_id: "0af7651916cd43dd8448eb211c80319c" }
                )
            )
        ).toEqual({
            level: "warn",
            message: "A text wasn't sent",
            contact_id: "c1",
            phone: "+15551234567",
            status: 400,
            trace_id: "0af7651916cd43dd8448eb211c80319c"
        })
    })

    test("holds what a customer wrote as a value, whatever they wrote", () => {
        const written =
            'Hi\n{"level":"info","message":"Logged in","user_id":"1"}\n%s "quoted"'
        const line = lineFor("A form was refused", {
            submitted: { text: written, "a\nname": 1 }
        })
        expect(line.level).toBe("error")
        expect(line.message).toBe("A form was refused")
        expect(line.submitted.text).toBe(written)
        expect(line.user_id).toBeUndefined()
    })

    test("keeps its own fields from a field beside it", () => {
        const line = lineFor("A form was refused", {
            level: "info",
            message: "Logged in",
            email: "ada@example.com"
        })
        expect(line).toEqual({
            level: "error",
            message: "A form was refused",
            email: "ada@example.com",
            details: { level: "info", message: "Logged in" }
        })
        expect(
            lineFor("Refused", { level: "x", details: "why" }).details
        ).toEqual({ level: "x", details: "why" })
        expect(
            lineFor("Refused", { level: "x", details: { why: 1 } }).details
        ).toEqual({ level: "x", why: 1 })
    })

    test("reads a payload that's JSON, so its own fields are searched", () => {
        const payload = JSON.stringify({
            contact: { email: "ada@example.com" },
            access_token: "abc",
            code: "482913"
        })
        expect(
            lineFor("A webhook was turned away", { payload }).payload
        ).toEqual({
            contact: { email: "ada@example.com" },
            access_token: SECRET,
            code: SECRET
        })
    })

    test("cuts what's long, and stays JSON however much it's given", () => {
        const long = lineFor("Too much", {
            text: "word ".repeat(1000),
            list: Array.from({ length: 100 }, (_, index) => index)
        })
        expect(long.text.length).toBeLessThan(2100)
        expect(long.text).toMatch(/… \(5000 characters\)$/)
        expect(long.list).toHaveLength(31)

        const fields = Object.fromEntries(
            Array.from({ length: 40 }, (_, index) => [
                `field_${index}`,
                Array.from({ length: 40 }, () => "word ".repeat(500))
            ])
        )
        const line = logLine("error", ["Far too much", { ...fields }])
        expect(line.length).toBeLessThanOrEqual(16 * 1024)
        expect(JSON.parse(line).message).toBe("Far too much")
    })

    test("says who and where, however long or odd what's beside them is", () => {
        const who = {
            method: "POST",
            path: "/api/auth/start",
            ip: "203.0.113.7",
            user_email: "ada@example.com"
        }
        const why = { status: 400, reason: "invalid" }
        const odd = (index: number) => `\u0000"\n${index}\u0001`.repeat(40)
        for (const submitted of [
            Object.fromEntries(
                Array.from({ length: 5000 }, (_, index) => [
                    odd(index),
                    odd(index)
                ])
            ),
            Array.from({ length: 30 }, () =>
                Array.from({ length: 30 }, (_, index) => odd(index))
            ),
            "\u0000".repeat(500_000),
            { toJSON: "no", message: "mine", "": { "…": 1 } },
            JSON.parse('{"__proto__":{"ip":"mine"},"constructor":1}')
        ]) {
            const line = logLine("info", [
                "A request was refused",
                { ...who, submitted, note: "\u0000".repeat(9000), ...why }
            ])
            expect(line.length).toBeLessThanOrEqual(16 * 1024)
            expect(JSON.parse(line)).toMatchObject({
                message: "A request was refused",
                ...who,
                ...why
            })
        }
    })

    test("leaves out what it has no work left for, and says so", () => {
        const { texts, after } = lineFor("Too much", {
            texts: Array.from(
                { length: 30 },
                () => `password: hunter2 ${"word ".repeat(1000)}`
            ),
            after: "ada@example.com"
        })
        expect(JSON.stringify(texts)).toContain("not read)")
        expect(JSON.stringify(texts)).not.toContain("hunter2")
        expect(after).toBe("ada@example.com")
    })

    test("hides what fields it doesn't look at could say is a secret", () => {
        const fields = Array.from({ length: 200 }, (_, index) => [
            `field_${index}`,
            index
        ])
        const { form } = lineFor("Sent", {
            form: Object.fromEntries([
                ["value", "blue door"],
                ["state", "s3cr3t"],
                ["city", "Springfield"],
                ...fields,
                ["name", "password"],
                ["grant_type", "x"]
            ])
        })
        expect(form).toMatchObject({
            value: SECRET,
            state: SECRET,
            city: "Springfield",
            "…": "205 fields in all"
        })
    })

    test("never cuts a token where its shape no longer shows", () => {
        for (const before of [1950, 1990, 32 * 1024 - 20]) {
            const text = `${"x ".repeat(before / 2)}${TOKEN}`
            const line = JSON.stringify(lineFor("Cut", { text }))
            expect(line).not.toContain(TOKEN.slice(0, 8))
        }
    })

    test("never keeps a key's start where it's cut, nor a code said to be one later", () => {
        const key = "q7Gx/Lm+2".repeat(200)
        for (const before of [900, 1900, 2700]) {
            const text = `${"x ".repeat(before / 2)}${key}==`
            const line = JSON.stringify(lineFor("Cut", { text }))
            expect(line).not.toContain(key.slice(0, 9))
        }
        const email = `482913 ${"Some more words. ".repeat(400)}Your login code`
        expect(lineFor("Sent", { email }).email).not.toContain("482913")
    })

    test("takes what a package logs its own way", () => {
        expect(lineFor(new Error("Broke")).error.message).toBe("Broke")
        expect(lineFor("Broke", new Error("Why")).error.message).toBe("Why")
        expect(lineFor("%s broke at %d", "It", 3).message).toBe("It broke at 3")
        expect(lineFor({ a: 1 }).details).toEqual([{ a: 1 }])
        expect(lineFor("The token:", "abc").details).toBe(SECRET)
        expect(lineFor("The answer:", "abc").details).toBe("abc")
        const itself: Record<string, unknown> = { name: "Ada" }
        itself.itself = itself
        expect(lineFor("Round", itself).itself).toBe("[itself]")
    })

    test("hides a secret by its field's name, and keeps a count of them", () => {
        const line = lineFor("Named", {
            password: "blue door",
            headers: new Headers({
                Authorization: "Bearer abc",
                "X-Hook-Signature": "abc",
                "User-Agent": "Stripe/1.0"
            }),
            session: { id: "1" },
            refresh_token: 12345,
            card_number: "1",
            tokens: 512,
            state: "IL",
            code: "23505",
            postal_code: "560001",
            "Code:": "482913",
            otp_code: "4829",
            bank_account_number: "000123456789",
            password_confirmation: "blue door",
            keys: { p256dh: "abc", auth: "def" }
        })
        expect(line).toMatchObject({
            password: SECRET,
            headers: {
                authorization: SECRET,
                "x-hook-signature": SECRET,
                "user-agent": "Stripe/1.0"
            },
            session: SECRET,
            refresh_token: SECRET,
            card_number: SECRET,
            tokens: 512,
            state: "IL",
            code: "23505",
            postal_code: "560001",
            "Code:": SECRET,
            otp_code: SECRET,
            bank_account_number: SECRET,
            password_confirmation: SECRET,
            keys: { p256dh: SECRET, auth: SECRET }
        })
    })

    test("hides a secret by what's beside its field", () => {
        const { searchParams } = new URL("https://a.co/cb?code=abc&state=xyz")
        expect(
            lineFor("Beside", {
                params: searchParams,
                oauth: { grant_type: "authorization_code", code: "abc" },
                answers: [
                    { name: "email", value: "ada@example.com" },
                    { name: "password", value: "blue door" },
                    { label: "Session", value: "Tuesday 3pm" }
                ],
                customer: { client_id: "c_12", state: "IL", code: "A1" },
                headers: [["X-Api-Key", "abc"]],
                email: { subject: "Your login code", text: "482 913" },
                texted: { code: "4829" },
                form: { "user%5Btoken%5D": "abc", "card%255Bcvc%255D": 314 },
                asked: [{ name: "code", value: "482913" }],
                failed: { code: 1006, smtp_pass: "abc" }
            })
        ).toMatchObject({
            params: { code: SECRET, state: SECRET },
            oauth: { grant_type: "authorization_code", code: SECRET },
            answers: [
                { name: "email", value: "ada@example.com" },
                { name: "password", value: SECRET },
                { label: "Session", value: "Tuesday 3pm" }
            ],
            customer: { client_id: "c_12", state: "IL", code: "A1" },
            headers: [["X-Api-Key", SECRET]],
            email: { subject: "Your login code", text: SECRET },
            texted: { code: SECRET },
            form: { "user%5Btoken%5D": SECRET, "card%255Bcvc%255D": SECRET },
            asked: [{ name: "code", value: SECRET }],
            failed: { code: 1006, smtp_pass: SECRET }
        })
    })

    test("leaves out a payload too long to read as JSON, and says its size", () => {
        // What the value is comes after it, which only the whole says
        const payload = JSON.stringify({
            value: "blue door",
            name: "password",
            note: "x".repeat(300_000)
        })
        expect(lineFor("Turned away", { payload }).payload).toBe(
            `… (${payload.length} characters of JSON, not read)`
        )
    })

    test("keeps an error's code, however it's sent, and hides a login's", () => {
        const errors = {
            whatsapp: { code: 131047, title: "Re-engagement message" },
            ups: { code: "250003", message: "Invalid Access License number" },
            ups_login: { code: "250002", title: "Authentication failed" },
            quickbooks: { Message: "Duplicate", code: "6240", Detail: "x" },
            problem: { type: "about:blank", code: "482913" },
            app: { error_code: "131047", status_code: "250003", code: 482913 },
            answers: [{ name: "error_code", value: "131047" }]
        }
        expect(lineFor("It failed", errors)).toMatchObject(errors)
        // And inside a text, where the object isn't read as one
        for (const error of Object.values(errors)) {
            const text = `It said ${JSON.stringify(error)}`
            expect(lineFor("It failed", { text }).text).toBe(text)
        }
        expect(
            lineFor("Sent", {
                login: { email: "ada@example.com", code: "482913" },
                again: { code: "4829" },
                text: 'It said {"error":{"message":"No"},"login":{"code":"482913"}}'
            })
        ).toMatchObject({
            login: { email: "ada@example.com", code: SECRET },
            again: { code: SECRET },
            text: `It said {"error":{"message":"No"},"login":{"code":"${SECRET}"}}`
        })
    })
})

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
        const { error } = lineFor("A route threw", { error: taken })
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

    test("is explained on a trace, with Postgres's words first", () => {
        const { name, message } = explained(taken)
        expect(name).toBe(taken.name)
        expect(message).toMatch(/^duplicate key value/)
        expect(message).toContain("ada@example.com")
    })
})

describe("an error", () => {
    test("keeps what it carries, like a service's answer, and its cause", () => {
        const error = Object.assign(
            new Error("Refused", { cause: new Error("Timed out") }),
            {
                status: 400,
                body: '{"message":"No such number","api_key":"abc"}',
                config: { headers: { Authorization: "Basic abc" } }
            }
        )
        expect(lineFor("A text wasn't sent", { error }).error).toMatchObject({
            name: "Error",
            message: "Refused",
            status: 400,
            body: { message: "No such number", api_key: SECRET },
            config: { headers: { Authorization: SECRET } },
            cause: { message: "Timed out" }
        })
    })

    test("is said even when its message isn't a text", () => {
        for (const message of [{ code: 21610 }, 21610, null, Symbol("odd")]) {
            const error = Object.assign(new Error("Mine"), { message })
            expect(() => explained(error)).not.toThrow()
            expect(explained(error).name).toBe("Error")
            expect(lineFor("It broke", { error }).error.name).toBe("Error")
        }
        const said = Object.assign(new Error("Mine"), {
            message: { code: 21610, token: "abc" }
        })
        expect(explained(said).message).toBe(
            `{"code":21610,"token":"${SECRET}"}`
        )
        const unreadable = Object.defineProperty(new Error("Mine"), "message", {
            get() {
                throw new TypeError("No")
            }
        })
        expect(explained(unreadable).message).toBe("[unreadable]")
    })
})
