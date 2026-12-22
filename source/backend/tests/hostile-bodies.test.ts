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
// one that held it would keep every visitor waiting: none may for longer
// than HELD_AT_MOST, nor for much more than twice as long when it's twice
// as large. The logs read no more of a line or a span than its work pays
// for (utilities/logs/work.ts), whatever's sent. This file runs in a
// process of its own (vitest.config.ts), for its tracing.

// The largest bodies the API takes, and a webhook
const API_BODY = 1024 * 1024
const WEBHOOK_BODY = 2 * 1024 * 1024

// The largest webhook that's read as the JSON it is
const READ_AS_JSON = 256 * 1024

// Many times what any of them takes, so a busy machine passes, and a tenth
// of what one that's read again for each of its fields does
const HELD_AT_MOST = 400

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

/**
 * The longest the server did nothing else while it answered a request with
 * this body, in milliseconds, in the best of a few tries, since a busy
 * machine can only add to it.
 */
async function held(send: (body: string) => Promise<void>, body: string) {
    let best = Number.POSITIVE_INFINITY
    for (let tries = 0; tries < 3; tries++) {
        let longest = 0
        let last = performance.now()
        let answered = false
        function tick() {
            const now = performance.now()
            longest = Math.max(longest, now - last)
            last = now
            if (!answered) {
                setImmediate(tick)
            }
        }
        setImmediate(tick)
        await tracer.startActiveSpan("POST", async (span) => {
            await send(body)
            span.end()
        })
        await new Promise((resolve) => setImmediate(resolve))
        answered = true
        best = Math.min(best, longest)
    }
    return best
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

test.each(Object.entries(HOSTILE))("%s", async (_, bodyOf) => {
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
        const send = async (body: string) => {
            const answered = await app.request(path, posted(body))
            expect(answered.status).toBe(status)
        }
        // A little under the most, so none is refused before it's read
        const whole = await held(send, bodyOf(most * 0.95))
        const half = await held(send, bodyOf((most * 0.95) / 2))
        expect(whole).toBeLessThan(HELD_AT_MOST)
        // Twice the size, and a little for the clock
        expect(whole).toBeLessThan(half * 2.5 + 50)
    }
    expect(written.length).toBeGreaterThanOrEqual(24)
    for (const line of written) {
        expect(line.length).toBeLessThanOrEqual(16 * 1024)
        // Still says who sent it, and where
        expect(JSON.parse(line)).toMatchObject({
            method: "POST",
            ip: "203.0.113.7",
            user_agent: "A phone"
        })
    }
    expect(exported.getFinishedSpans()).toHaveLength(24)
})
