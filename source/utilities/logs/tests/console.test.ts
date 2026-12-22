import {
    InMemorySpanExporter,
    SimpleSpanProcessor,
    TracerProvider
} from "@opentelemetry/sdk-trace"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { scrubSpan, writeLogsAsJson } from "../console"
import { SECRET } from "../names"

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

test("a value that can't be read costs its fields, and nothing else", () => {
    const written = writing()
    const unreadable = {
        get email() {
            throw new TypeError("No")
        }
    }
    expect(() => console.warn("It broke", unreadable)).not.toThrow()
    expect(JSON.parse(written[0] ?? "")).toEqual({
        level: "warn",
        message: "It broke",
        unreadable: "TypeError"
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
                    scrubSpan(span)
                    processor.onEnd(span)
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
        "db.query.text": 'select "token" from "things" where "code" = $1',
        "http.request.header.authorization": SECRET,
        "dbos.operation.workflow_id": RUN_ID
    })
    expect(finished?.status.message).toBe(`token=${SECRET}`)
    expect(JSON.stringify(finished?.events)).not.toContain("abc123")
})
