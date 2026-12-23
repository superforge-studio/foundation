import { describe, expect, test } from "vitest"
import { explained, scrub } from "../errors"
import { logLine } from "../line"
import { isSecretName } from "../names"

// What anyone can send is read for its secrets on the server's one thread,
// so nothing they write may take long: a pattern that goes back over what
// it's read costs a text's length squared, minutes for a body the API takes.
// Each has a second, far more than any needs, so a busy machine passes and
// one of those doesn't

const LENGTH = 100_000

/** `text` over and over, to a length no line is read to */
function many(text: string) {
    return text.repeat(LENGTH / text.length)
}

// What it took of the processor, which nothing else running adds to
function milliseconds(work: () => void) {
    const before = process.threadCpuUsage()
    work()
    const { user, system } = process.threadCpuUsage(before)
    return (user + system) / 1000
}

describe("a text made to be slow takes no longer than any other", () => {
    test.each([
        " ",
        "\n",
        "\\",
        "a",
        "1",
        "1 ",
        "4242 ",
        "a.",
        "a-",
        "a:",
        "a: ",
        "a=",
        "+",
        "%23",
        "%25",
        "%26a%3D",
        '"',
        '"a":',
        '"token":[',
        '"name":"session","value":["a b",{',
        '"code":"',
        "your code is ",
        "a%5B=",
        '"token":"\\',
        "token: ",
        "<a ",
        "<token>",
        'name="token"\r\n',
        "eyJ-",
        "AA11",
        "DE89 ",
        "push.",
        "https://a.",
        "https://push.",
        "a://a:",
        "postgres://a:",
        "/login#",
        "bearer ",
        "basic ",
        "account ",
        "password is ",
        "-----BEGIN ",
        "Failed query: ",
        "Failed query: \nparams: ",
        "Failed query: select a, ",
        " returning a, ",
        "Failed query: insert into a (\\n\\nparams: ",
        "Failed query: a\nparams: https://a.",
        "1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c-",
        "AC0",
        "Key (a",
        "Failed query: \nparams: https%3A%2F%2F%2541",
        "Failed query: \nparams: a.com%25"
    ])("%j", (part) => {
        const text = many(part)
        expect(milliseconds(() => scrub(text))).toBeLessThan(1000)
        // With an end that no pattern was looking for
        expect(milliseconds(() => scrub(`:${text}x@`))).toBeLessThan(1000)
    })
})

test.each(["[]", "[1]", "[123456789]", "[", "a["])(
    "a name made of %j is as quick to read as any other",
    (part) => {
        const name = `${part.repeat(390 / part.length)}-`
        const taken = milliseconds(() => {
            for (let read = 0; read < 30_000; read++) {
                isSecretName(name)
            }
        })
        expect(taken).toBeLessThan(1000)
    }
)

test("a line costs what's kept of it, not what was sent", () => {
    // As large a body as the API takes, in one text, in many, and in many
    // more small things
    const bodies = [
        { a: many(" ").repeat(10) },
        Object.fromEntries(
            Array.from({ length: 30 }, (_, index) => [
                `field_${index}`,
                `${" ".repeat(32 * 1024)}x`
            ])
        ),
        // Names someone wrote, as long as values, and slow to decode
        ...["<%", "<a>%", "<+", "%2525aa<"].map((part) =>
            Object.fromEntries(
                Array.from({ length: 900 }, (_, index) => [
                    `${index}${many(part).slice(0, 1000)}`,
                    1
                ])
            )
        ),
        Array.from({ length: 30 }, () =>
            Array.from({ length: 30 }, () =>
                Array.from({ length: 30 }, () => "a: 4242 %2B")
            )
        )
    ]
    for (const submitted of bodies) {
        const taken = milliseconds(() => {
            const line = logLine("info", [
                "A request was refused",
                { submitted }
            ])
            expect(line.length).toBeLessThanOrEqual(16 * 1024)
        })
        expect(taken).toBeLessThan(1000)
    }
    // Postgres quotes a value it refused, whole
    const quoted = many("a-").repeat(50)
    const refused = Object.assign(new Error(`invalid: "${quoted}"`), {
        severity: "ERROR",
        routine: "string_to_uuid",
        code: "42601",
        detail: `Token "${quoted}" is invalid.`,
        where: quoted
    })
    const failed = Object.assign(new Error("Failed query: "), {
        query: 'select "id" from "texts" where "id" = $1',
        params: [quoted],
        cause: refused
    })
    for (const thrown of [refused, failed]) {
        expect(
            milliseconds(() => logLine("error", ["It failed", thrown]))
        ).toBeLessThan(1000)
        expect(milliseconds(() => logLine("error", [thrown]))).toBeLessThan(
            1000
        )
        expect(milliseconds(() => explained(thrown))).toBeLessThan(1000)
    }
    const error = new Error(many(" ").repeat(10))
    expect(milliseconds(() => explained(error))).toBeLessThan(1000)
    expect(explained(error).message.length).toBeLessThan(10_000)
    expect(milliseconds(() => logLine("error", [error]))).toBeLessThan(1000)
})
