import { format } from "node:util"
import { scrub } from "./errors.ts"
import { LIMITS, type Limits, plain } from "./plain.ts"

// One line of the server's logs, from what `console` was given: JSON, which
// Railway reads, so its `message` and `level` are the line's own and every
// other field is searched by name (`@contact_id:…`). What a customer wrote
// is a field's value, quoted and escaped, so it can't end the line, start
// another or pass for one of the app's own. Node runs this file from
// source, for source/tracing.ts, so it imports nothing by `@/`.

export type LogLevel = "debug" | "info" | "log" | "warn" | "error"

/** What a line says: its message, and the fields beside it. */
export type Logged = { message: string; fields: Record<string, unknown> }

// The most of a line that's kept, in characters. Past it, it's written
// again with shorter values, so it's still JSON, and still searched by name
const LINE_AT_MOST = 16 * 1024

const SHORTER: readonly Limits[] = [
    LIMITS,
    { text: 300, items: 10, depth: 5 },
    { text: 80, items: 5, depth: 3 }
]

// The fields a line has of its own, by the names Railway reads them by too,
// which a field beside the message by the same name would replace
const OWN_FIELDS = ["message", "msg", "level", "severity", "trace_id"]

/**
 * What `console` was given, as a line says it: its message, and its fields,
 * plain, with secrets replaced and long values cut. An error on its own is
 * its message, with the whole of it as `error`, and what a package logs
 * some other way is kept as `details`.
 */
export function read(logged: readonly unknown[], limits = LIMITS): Logged {
    const [first, ...rest] = logged
    if (first instanceof Error) {
        return {
            message: scrub(`${first.name}: ${first.message}`).slice(
                0,
                limits.text
            ),
            fields: {
                error: plain(first, limits),
                ...(rest.length === 0 ? {} : { details: plain(rest, limits) })
            }
        }
    } else if (typeof first !== "string") {
        return { message: "log", fields: { details: plain(logged, limits) } }
    } else if (rest.length > 0 && /%[sdifjoOc]/.test(first)) {
        // A package's own, with its values put into the message
        return {
            message: scrub(
                format(first, ...rest.map((value) => plain(value, limits)))
            ).slice(0, limits.text),
            fields: {}
        }
    } else {
        return {
            message: scrub(first).slice(0, limits.text),
            fields: fieldsBeside(rest, limits)
        }
    }
}

function fieldsBeside(rest: readonly unknown[], limits: Limits) {
    const [only] = rest
    if (rest.length === 0) {
        return {}
    } else if (rest.length > 1) {
        return { details: plain(rest, limits) }
    } else if (only instanceof Error) {
        return { error: plain(only, limits) }
    } else if (!isFields(only)) {
        return { details: plain(only, limits) }
    } else {
        const fields = plain(only, limits)
        return isFields(fields) ? withoutOwn(fields) : { details: fields }
    }
}

function isFields(value: unknown): value is Record<string, unknown> {
    return (
        typeof value === "object" &&
        value !== null &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value))
    )
}

// A field named like one of the line's own is kept in `details`
function withoutOwn(fields: Record<string, unknown>) {
    const named = Object.entries(fields)
    const own = named.filter(([name]) => OWN_FIELDS.includes(name))
    return own.length === 0
        ? fields
        : {
              ...Object.fromEntries(
                  named.filter(([name]) => !OWN_FIELDS.includes(name))
              ),
              details: Object.fromEntries(own)
          }
}

/**
 * The line for what `console[level]` was given, with the trace it's in, if
 * any: at most LINE_AT_MOST characters, on one line whatever's in it.
 */
export function logLine(
    level: LogLevel,
    logged: readonly unknown[],
    trace_id?: string
) {
    for (const limits of SHORTER) {
        const { message, fields } = read(logged, limits)
        const line = JSON.stringify({
            level: level === "log" ? "info" : level,
            message,
            ...fields,
            trace_id
        })
        if (line.length <= LINE_AT_MOST) {
            return line
        }
    }
    const { message } = read(logged.slice(0, 1))
    return JSON.stringify({ level, message, cut: true, trace_id })
}
