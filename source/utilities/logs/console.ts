import { type Attributes, trace } from "@opentelemetry/api"
import type { ReadableSpan } from "@opentelemetry/sdk-trace"
import { scrubbedTo } from "./errors.ts"
import { type LogLevel, logLine, read } from "./line.ts"
import { isSecretName, SECRET } from "./names.ts"

// Where the server's logs and spans leave the process, and so where every
// one of them loses its secrets, whoever wrote it: the app, DBOS or any
// other package. source/tracing.ts sets it up, before anything else runs.
// Node runs this file from source, so it imports nothing by `@/`.

const LEVELS: readonly LogLevel[] = ["debug", "info", "log", "warn", "error"]

// How much of any attribute a span keeps, which is where Railway cuts one,
// and of what's logged beside a message
const ATTRIBUTE = 16 * 1024
const SPAN_DETAILS = 8 * 1024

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
 * Takes the secrets out of a finished span, before it's exported: the
 * addresses the instrumentations recorded, coming in and going out, and
 * what was thrown or logged in it, by DBOS and the instrumentations as much
 * as by the app. A query's statement stays as it is, which has no values.
 */
export function scrubSpan(span: ReadableSpan) {
    scrubAttributes(span.attributes)
    for (const event of span.events) {
        event.name = scrubbedTo(ATTRIBUTE, event.name)
        scrubAttributes(event.attributes ?? {})
    }
    if (span.status.message !== undefined) {
        span.status.message = scrubbedTo(ATTRIBUTE, span.status.message)
    }
}

function scrubAttributes(attributes: Attributes) {
    for (const [name, value] of Object.entries(attributes)) {
        if (name.startsWith("db.") || name === DETAILS) {
            // The statement, and the database's name and address, and what
            // was logged, whose secrets went as it was
        } else if (isSecretName(name.split(".").at(-1) ?? "")) {
            attributes[name] = SECRET
        } else if (typeof value === "string") {
            attributes[name] = scrubbedTo(ATTRIBUTE, value)
        } else if (Array.isArray(value)) {
            attributes[name] = value.map((each) =>
                typeof each === "string"
                    ? scrubbedTo(ATTRIBUTE, each)
                    : String(each)
            )
        }
    }
}
