import {
    InMemorySpanExporter,
    type ReadableSpan,
    SimpleSpanProcessor,
    TracerProvider
} from "@opentelemetry/sdk-trace"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { scrubSpan, writeLogsAsJson } from "../console"
import { SECRET } from "../names"
import { spanWork, UNREAD } from "../work"

// Where the logs and the spans leave the process: each thing logged is one
// line of JSON, and a span has lost its secrets by the time it's exported

const RUN_ID = "tell-team-of-new-member-1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c"

const LEVELS = ["debug", "info", "log", "warn", "error"] as const

let kept: Pick<Console, (typeof LEVELS)[number]>
beforeEach(() => {
    const { debug, info, log, warn, error } = console
    kept = { debug, info, log, warn, error }
})
afterEach(() => {
    Object.assign(console, kept)
})

/** What each `console` method writes once the logs are JSON */
function writing() {
    const written: string[] = []
    for (const level of LEVELS) {
        console[level] = vi.fn((line: string) => {
            written.push(line)
        })
    }
    writeLogsAsJson()
    return written
}

test("everything logged is one line of JSON, without its secrets", () => {
    const written = writing()
    console.info("Logged in", { user_email: "ada@example.com" })
    console.log("From a package:\ntoken=abc123")
    console.error("It broke", { error: new Error("password: hunter2") })
    expect(written.map((line) => JSON.parse(line))).toMatchObject([
        { level: "info", message: "Logged in", user_email: "ada@example.com" },
        { level: "info", message: `From a package:\ntoken=${SECRET}` },
        { level: "error", error: { message: `password: ${SECRET}` } }
    ])
    expect(written.join()).not.toContain("\n")
})

test("a value that can't be read costs itself, and nothing else", () => {
    const written = writing()
    const unreadable = {
        get email() {
            throw new TypeError("No")
        },
        phone: "555"
    }
    expect(() => console.warn("It broke", unreadable)).not.toThrow()
    expect(JSON.parse(written[0] ?? "")).toEqual({
        level: "warn",
        message: "It broke",
        email: "[unreadable]",
        phone: "555"
    })
})

test("a span is exported with who it's about, and without its secrets", () => {
    const exported = new InMemorySpanExporter()
    const processor = new SimpleSpanProcessor({ exporter: exported })
    const provider = new TracerProvider({
        spanProcessors: [
            {
                onStart: (span, context) => processor.onStart(span, context),
                onEnd: (span) => {
                    if (scrubSpan(span)) {
                        processor.onEnd(span)
                    }
                },
                forceFlush: () => processor.forceFlush(),
                shutdown: () => processor.shutdown()
            }
        ]
    })
    const span = provider.getTracer("test").startSpan("GET", {
        attributes: {
            "url.query": "email=ada%40example.com&text=blue+door&token=abc123",
            "url.full": "https://api.example/check?api_key=abc123&phone=555",
            "http.target": "/pay?card%5Bcvc%5D=314&user%255Btoken%255D=abc123",
            "db.query.text": 'select "token" from "things" where "code" = $1',
            "http.request.header.authorization": ["Bearer abc123"],
            // What a run's trace is found by
            "dbos.operation.workflow_id": RUN_ID
        }
    })
    span.recordException(new Error("password: abc123"))
    span.setStatus({ code: 2, message: "token=abc123" })
    span.end()

    const [finished] = exported.getFinishedSpans()
    expect(finished?.attributes).toEqual({
        "url.query": `email=ada%40example.com&text=blue+door&token=${SECRET}`,
        "url.full": `https://api.example/check?api_key=${SECRET}&phone=555`,
        "http.target": `/pay?card%5Bcvc%5D=${SECRET}&user%255Btoken%255D=${SECRET}`,
        "db.query.text": 'select "token" from "things" where "code" = $1',
        "http.request.header.authorization": SECRET,
        "dbos.operation.workflow_id": RUN_ID
    })
    expect(finished?.status.message).toBe(`token=${SECRET}`)
    expect(JSON.stringify(finished?.events)).not.toContain("abc123")
})

// A query's span, as `pg`'s instrumentation leaves a failed one: the
// exception says the code, and the status Postgres's words
test.each([
    ['select "id" from "feeds" where "feed_token" = $1', "22P02", SECRET],
    ['select "id" from "texts" where "id" = $1', "22P02", '"plain-one"'],
    ['select "id" from "feeds" where "feed_token" = $1', "42P01", '"plain-one"']
])(
    "a query's span says what Postgres quotes only when it's no secret: %s, %s",
    (statement, code, quoted) => {
        const span = spanWith({
            attributes: { "db.query.text": statement },
            events: [
                {
                    name: "exception",
                    time: [0, 0],
                    attributes: {
                        "exception.message": `PostgreSQL error of type 'error' occurred (code: ${code})`
                    }
                }
            ],
            status: { code: 2, message: 'it didn\'t fit: "plain-one"' }
        })
        expect(scrubSpan(span)).toBe(true)
        expect(span.status.message).toBe(`it didn't fit: ${quoted}`)
    }
)

/** A finished span with these details, as an instrumentation left it */
function spanWith(details: Partial<ReadableSpan>): ReadableSpan {
    const exported = new InMemorySpanExporter()
    const provider = new TracerProvider({
        spanProcessors: [new SimpleSpanProcessor({ exporter: exported })]
    })
    provider.getTracer("test").startSpan("GET").end()
    const [span] = exported.getFinishedSpans()
    if (span === undefined) {
        throw new Error("No span")
    }
    return Object.assign(Object.create(span), details)
}

test("a span is read no further than its work goes, and says so", () => {
    const attributes = Object.fromEntries(
        Array.from({ length: 128 }, (_, index) => [
            `app.fact_${index}`,
            `token=abc123 ${"word ".repeat(4000)}`
        ])
    )
    const events = Array.from({ length: 128 }, () => ({
        name: "password: abc123",
        time: [0, 0] as [number, number],
        attributes: { fact: "password: abc123", many: ["token=abc123"] }
    }))
    const span = spanWith({ attributes, events, status: { code: 2 } })
    expect(scrubSpan(span)).toBe(true)
    const said = JSON.stringify([span.attributes, span.events])
    expect(said).not.toContain("abc123")
    expect(said).toContain("not read)")
    expect(said.split("word").length * 5).toBeLessThan(spanWork().read)
    expect(UNREAD).toContain("not read")
})

test("a span that can't be read loses its details, never the server", () => {
    // One detail that throws, beside a secret not yet taken out
    const attributes = { "url.query": "token=abc123" }
    Object.defineProperty(attributes, "app.odd", {
        enumerable: true,
        configurable: true,
        get: () => {
            throw new Error("No")
        },
        set: () => {}
    })
    const span = spanWith({
        attributes,
        events: [
            {
                name: "password: abc123",
                time: [0, 0],
                attributes: { fact: "password: abc123" }
            }
        ],
        status: { code: 2, message: "token=abc123" }
    })
    expect(scrubSpan(span)).toBe(true)
    expect(span.attributes["url.query"]).toBe("[unreadable]")
    expect(span.status.message).toBe("[unreadable]")
    expect(JSON.stringify(span.events)).not.toContain("abc123")

    // And one that can't lose them isn't exported
    expect(
        scrubSpan(
            spanWith({
                attributes: Object.freeze({ "url.query": "token=abc123" })
            })
        )
    ).toBe(false)
})
