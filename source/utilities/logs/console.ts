import { type Attributes, trace } from "@opentelemetry/api"
import type { ReadableSpan } from "@opentelemetry/sdk-trace"
import { mayHoldSecrets, postgresWords, scrubbedTo } from "./errors.ts"
import { type LogLevel, logLine, read } from "./line.ts"
import { withoutLinks } from "./links.ts"
import { isSecretName, SECRET } from "./names.ts"
import { EACH, spanWork, spend, UNREAD, type Work } from "./work.ts"

// Where the server's logs and spans leave the process, and so where every
// one of them loses its secrets, whoever wrote it: the app, DBOS or any
// other package. source/tracing.ts sets it up, before anything else runs.
// Node runs this file from source, so it imports nothing by `@/`.

const LEVELS: readonly LogLevel[] = ["debug", "info", "log", "warn", "error"]

// How much of any attribute a span keeps, which is where Railway cuts one,
// and of what's logged beside a message
const ATTRIBUTE = 16 * 1024
const SPAN_DETAILS = 8 * 1024

// What stands for a detail of a span that couldn't be read
const UNREADABLE = "[unreadable]"

// What's logged beside a message, on a span: written with no secret in it
const DETAILS = "log.details"

/**
 * Makes `console` write each thing it's given as one line of JSON
 * (./line.ts), which Railway's logs search by its fields, with the ID of
 * the trace it was logged in, to go from the logs to the trace. What's
 * logged while a span runs is kept on it too, as an event named for its
 * message (always a static string, workbench/writing-code.md, "Logging and
 * tracing"), with its fields beside it, so a trace has its own logs. An
 * error logged marks its span `app.error_logged`, which Railway's Traces
 * page searches by. Every line goes to stdout, a warning's too, since
 * Railway makes whatever comes on stderr an error.
 */
export function writeLogsAsJson() {
    const write = console.log.bind(console)
    for (const level of LEVELS) {
        console[level] = (...logged: unknown[]) => {
            write(line(level, logged))
        }
    }
}

// Logging never throws: a value that can't be read, like one whose getter
// throws, costs its line's fields, not the request it was logged in
function line(level: LogLevel, logged: readonly unknown[]) {
    try {
        return written(level, logged)
    } catch (error) {
        return logLine(level, [
            typeof logged[0] === "string" ? logged[0] : "log",
            { unreadable: error instanceof Error ? error.name : typeof error }
        ])
    }
}

// The line, with the running span given its own copy of what it says
function written(level: LogLevel, logged: readonly unknown[]) {
    const span = trace.getActiveSpan()
    if (span === undefined || !span.isRecording()) {
        return logLine(level, logged)
    }
    const whole = read(logged)
    span.addEvent(whole.message, {
        "log.severity": level,
        [DETAILS]: JSON.stringify(whole.fields).slice(0, SPAN_DETAILS)
    })
    if (level === "error") {
        span.setAttribute("app.error_logged", true)
    }
    return logLine(level, logged, {
        trace_id: span.spanContext().traceId,
        whole
    })
}

/**
 * Takes the secrets out of a finished span, before it's exported, and says
 * whether it can be: the addresses the instrumentations recorded, coming in
 * and going out, and what was thrown or logged in it, by DBOS and the
 * instrumentations as much as by the app. A query's statement stays as it
 * is, which has no values. However much is in it, it reads no more than a
 * span's work pays for (./work.ts).
 *
 * It never throws, which would stop the server: a span that can't be read
 * loses its details, and one that can't lose them isn't exported.
 */
export function scrubSpan(span: ReadableSpan) {
    try {
        scrubDetails(span)
        return true
    } catch {
        return dropDetails(span)
    }
}

function scrubDetails(span: ReadableSpan) {
    const work = spanWork()
    if (span.status.message !== undefined) {
        span.status.message = statusOf(span, span.status.message, work)
    }
    scrubAttributes(span.attributes, work)
    for (const event of span.events) {
        event.name = spend(work, "read", EACH)
            ? scrubbedTo(ATTRIBUTE, event.name, work)
            : UNREAD
        scrubAttributes(event.attributes ?? {}, work)
    }
}

// What a span says went wrong. A query's says it in Postgres's words, whose
// code is only in the exception beside them (`… occurred (code: 22P02)`)
function statusOf(span: ReadableSpan, message: string, work: Work) {
    const statement = span.attributes["db.query.text"]
    if (typeof statement !== "string") {
        return scrubbedTo(ATTRIBUTE, message, work)
    }
    const [, code = ""] =
        span.events
            .map(({ attributes }) => attributes?.["exception.message"])
            .map((said) => /\(code: (\w{5})\)/.exec(String(said)))
            .find((found) => found !== null) ?? []
    const said = postgresWords(message, code, mayHoldSecrets(statement))
    return withoutLinks(scrubbedTo(ATTRIBUTE, said, work))
}

function scrubAttributes(attributes: Attributes, work: Work) {
    for (const [name, value] of Object.entries(attributes)) {
        if (name.startsWith("db.") || name === DETAILS) {
            // The statement, and the database's name and address, and what
            // was logged, whose secrets went as it was
        } else if (!spend(work, "read", EACH)) {
            attributes[name] = UNREAD
        } else if (isSecretName(name.split(".").at(-1) ?? "")) {
            attributes[name] = SECRET
        } else if (typeof value === "string") {
            attributes[name] = scrubbedTo(ATTRIBUTE, value, work)
        } else if (Array.isArray(value)) {
            attributes[name] = scrubbedItems(value, work)
        }
    }
}

// An attribute of many: as many as there's the work for, and how many more
function scrubbedItems(items: unknown[], work: Work) {
    const kept: string[] = []
    for (const item of items) {
        if (!spend(work, "read", EACH)) {
            return [...kept, `… (${items.length} in all)`]
        }
        kept.push(
            typeof item === "string"
                ? scrubbedTo(ATTRIBUTE, item, work)
                : String(item)
        )
    }
    return kept
}

// A span with nothing in it but its name, its times and where it was
function dropDetails(span: ReadableSpan) {
    try {
        const all = [span, ...span.events].map(
            ({ attributes = {} }) => attributes
        )
        for (const attributes of all) {
            for (const name of Object.keys(attributes)) {
                attributes[name] = UNREADABLE
            }
        }
        for (const event of span.events) {
            event.name = UNREADABLE
        }
        if (span.status.message !== undefined) {
            span.status.message = UNREADABLE
        }
        return true
    } catch {
        return false
    }
}
