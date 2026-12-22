import { context, trace } from "@opentelemetry/api"
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks"
import {
    InMemorySpanExporter,
    SimpleSpanProcessor,
    TracerProvider
} from "@opentelemetry/sdk-trace"
import { DrizzleQueryError } from "drizzle-orm/errors"
import { Hono } from "hono"
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest"
import { z } from "zod"
import { testApi } from "@/backend/tests/support/api"
import type { WebhookSource } from "@/backend/webhooks/sources"
import { scrubSpan, writeLogsAsJson } from "@/utilities/logs/console"
import { tracer } from "@/utilities/tracing"
import { answerUnexpected, validated } from "../failures"

// Bodies made to be slow to log, as large as the server takes, through the
// routes anyone can call, with their logs written and their spans scrubbed
// as they are on Railway (source/tracing.ts). The server has one thread, so
// one that held it would keep every visitor waiting: none may take it for
// longer than HELD_AT_MOST. The logs read no more of a line or a span than its work pays
// for (utilities/logs/work.ts), whatever's sent. This file runs in a
// process of its own (vitest.config.ts), for its tracing.

// The largest bodies the API takes, and a webhook
const API_BODY = 1024 * 1024
const WEBHOOK_BODY = 2 * 1024 * 1024

// The largest webhook that's read as the JSON it is
const READ_AS_JSON = 256 * 1024

// The most of the processor's time a request may take, in milliseconds:
// many times what any of them does, and a fraction of what one that's read
// again for each of its fields does. It's this thread's time alone, so a
// busy machine, which makes everything wait, adds nothing to it
const HELD_AT_MOST = 1500

// How long a test may take to run, however busy the machine is
const TEST_TIMEOUT = 60_000

const exported = new InMemorySpanExporter()
const exporting = new SimpleSpanProcessor({ exporter: exported })

beforeAll(() => {
    context.setGlobalContextManager(
        new AsyncLocalStorageContextManager().enable()
    )
    trace.setGlobalTracerProvider(
        new TracerProvider({
            spanProcessors: [
                {
                    onStart: (span, parent) => exporting.onStart(span, parent),
                    onEnd: (span) => {
                        if (scrubSpan(span)) {
                            exporting.onEnd(span)
                        }
                    },
                    forceFlush: () => exporting.forceFlush(),
                    shutdown: () => exporting.shutdown()
                }
            ]
        })
    )
})

// `console` as the server has it, its lines kept rather than printed
const { debug, info, log, warn, error } = console
let written: string[] = []
beforeEach(() => {
    written = []
    exported.reset()
    console.log = (line: string) => {
        written.push(line)
    }
    writeLogsAsJson()
})
afterEach(() => {
    Object.assign(console, { debug, info, log, warn, error })
})

/** As many of `item(index)` as make about `length` characters. */
function many(length: number, item: (index: number) => string) {
    const items: string[] = []
    for (let left = length, index = 0; left > 0; index++) {
        const next = item(index)
        items.push(next)
        left -= next.length + 1
    }
    return items
}

// `id` with its letters apart, a different way each time, all one name to
// the logs, which read `name` and `id` as naming the value beside them
function spelled(index: number) {
    return `i${"_-. "[index % 4]}${index.toString(4).replace(/\d/g, (digit) => "_-. "[Number(digit)] ?? "")}d`
}

const HOSTILE: Record<string, (length: number) => string> = {
    "a long value beside thousands of names": (length) =>
        `{"value":[${many(length / 2, () => "1")}],${many(length / 2, (index) => `"${spelled(index)}":"x"`)}}`,
    "a value named over and over in a text": (length) =>
        JSON.stringify({
            text: many(
                length * 0.8,
                () => '"name":"session","value":["a b",{'
            ).join("")
        }),
    "lists in lists": (length) =>
        `{"value":${"[".repeat(length / 2)}${"]".repeat(length / 2)}}`,
    "objects in objects": (length) =>
        `${'{"value":'.repeat(length / 10)}1${"}".repeat(length / 10)}`,
    "small fields": (length) =>
        `{${many(length, (index) => `"${index.toString(36)}":0`)}}`,
    "fields with odd names": (length) =>
        `{${many(length, (index) => `"${index}%2525<%5B\\n\\u0000":"\\u0000"`)}}`,
    "names that are lists in lists": (length) =>
        `{${many(length, (index) => `"${index}${"[]".repeat(190)}-":0`)}}`,
    "a name as long as the body": (length) =>
        `{"${"%25".repeat(length / 3)}token":"abc"}`,
    "long values in lists": (length) =>
        `{"value":[${many(length, () => `[${many(3000, () => `"${"1+".repeat(500)}"`)}]`)}]}`,
    "JSON in texts": (length) =>
        JSON.stringify(
            many(length * 0.4, () => JSON.stringify(many(900, () => '{"a":1}')))
        ),
    "an email about a code": (length) =>
        JSON.stringify({
            subject: "Hello",
            text: `482913 ${"your code is 1 ".repeat(length / 15)}`
        }),
    ...Object.fromEntries(
        [
            " ",
            "1+",
            "basic A%25",
            ":a",
            "4242 ",
            "%2525aa<",
            'name="token"\r\n'
        ].map((part) => [
            `${JSON.stringify(part)} over and over`,
            (length: number) =>
                JSON.stringify({
                    text: part.repeat(length / JSON.stringify(part).length)
                })
        ])
    )
}

// A webhook from anyone, which its source turns away once it's read it
const turned_away: WebhookSource = {
    name: "sample",
    verify: () => ({
        ok: false,
        error: { reason: "bad-signature", problem: "Not its own" }
    }),
    deliveryId: () => null,
    events: () => ({ ok: true, data: [] })
}

// A route whose query fails, with all it was sent in the error
const breaks = new Hono()
    .onError(answerUnexpected)
    .post("/breaks", validated("json", z.unknown()), async (hono) => {
        const sent = await hono.req.text()
        throw new DrizzleQueryError(
            "insert into notes (body) values ($1)",
            [sent, hono.req.valid("json")],
            new Error(`Not a note: "${sent}"`)
        )
    })

/** How much of the processor's time `answer` took, in milliseconds. */
async function held(answer: () => Promise<void>) {
    const before = process.threadCpuUsage()
    await tracer.startActiveSpan("POST", async (span) => {
        await answer()
        span.end()
    })
    const { user, system } = process.threadCpuUsage(before)
    return (user + system) / 1000
}

function posted(body: string) {
    return {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Real-IP": "203.0.113.7",
            "User-Agent": "A phone"
        },
        body
    }
}

test.each(Object.entries(HOSTILE))(
    "%s",
    { timeout: TEST_TIMEOUT },
    async (_, bodyOf) => {
        const { api } = await testApi({ webhook_sources: [turned_away] })
        const routes = [
            { path: "/api/auth/start", most: API_BODY, app: api, status: 400 },
            ...[WEBHOOK_BODY, READ_AS_JSON].map((most) => ({
                path: "/api/webhooks/sample",
                most,
                app: api,
                status: 401
            })),
            { path: "/breaks", most: API_BODY, app: breaks, status: 500 }
        ]
        for (const { path, most, app, status } of routes) {
            // A little under the most, so none is refused before it's read
            const request = posted(bodyOf(most * 0.95))
            const took = await held(async () => {
                const answered = await app.request(path, request)
                expect(answered.status).toBe(status)
            })
            expect(took).toBeLessThan(HELD_AT_MOST)
        }
        expect(written.length).toBeGreaterThanOrEqual(routes.length)
        for (const line of written) {
            expect(line.length).toBeLessThanOrEqual(16 * 1024)
            // Still says who sent it, and where
            expect(JSON.parse(line)).toMatchObject({
                method: "POST",
                ip: "203.0.113.7",
                user_agent: "A phone"
            })
        }
        expect(exported.getFinishedSpans()).toHaveLength(routes.length)
    }
)
