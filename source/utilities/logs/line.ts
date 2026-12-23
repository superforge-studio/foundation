import { format } from "node:util"
import { nameOf, saidBy, saidTo, scrubbedTo } from "./errors.ts"
import { fittedFields } from "./fit.ts"
import { isSecretBeside, SECRET } from "./names.ts"
import { plain, TEXT_AT_MOST } from "./plain.ts"
import { lineWork, type Work } from "./work.ts"

// One line of the server's logs, from what `console` was given: JSON, which
// Railway reads, so its `message` and `level` are the line's own and every
// other field is searched by name (`@contact_id:…`). What a customer wrote
// is a field's value, quoted and escaped, so it can't end the line, start
// another or pass for one of the app's own. Node runs this file from
// source, for source/tracing.ts, so it imports nothing by `@/`.

export type LogLevel = "debug" | "info" | "log" | "warn" | "error"

/** What a line says: its message, and the fields beside it. */
export type Logged = { message: string; fields: Record<string, unknown> }

// The most of a line that's kept, in characters. Past it, its longest
// values are cut again (./fit.ts), so it's still JSON, and still searched
// by name
const LINE_AT_MOST = 16 * 1024

// The fields a line has of its own, by the names Railway reads them by too,
// which a field beside the message by the same name would replace
const OWN_FIELDS = ["message", "msg", "level", "severity", "trace_id"]

/**
 * What `console` was given, as a line says it: its message, and its fields,
 * plain, with secrets replaced and long values cut. An error on its own is
 * its message, with the whole of it as `error`, and what a package logs
 * some other way is kept as `details`. However much it was given, it reads
 * no more than a line's work pays for (./work.ts).
 */
export function read(logged: readonly unknown[]): Logged {
    const work = lineWork()
    const [first, ...rest] = logged
    if (first instanceof Error) {
        return {
            message: saidTo(
                TEXT_AT_MOST,
                first,
                `${nameOf(first)}: ${saidBy(first)}`,
                work
            ),
            fields: {
                error: plain(first, work),
                ...(rest.length === 0 ? {} : { details: plain(rest, work) })
            }
        }
    } else if (typeof first !== "string") {
        return { message: "log", fields: { details: plain(logged, work) } }
    } else if (
        rest.length > 0 &&
        first.length <= TEXT_AT_MOST &&
        /%[sdifjoOc]/.test(first)
    ) {
        // A package's own, with its values put into the message
        const values = rest.map((value) => plain(value, work))
        return {
            message: scrubbedTo(TEXT_AT_MOST, format(first, ...values)),
            fields: {}
        }
    } else {
        return {
            message: scrubbedTo(TEXT_AT_MOST, first, work),
            fields: isNameOfSecret(first, rest)
                ? { details: SECRET }
                : fieldsBeside(rest, work)
        }
    }
}

// Whether what's logged is a secret's name and then the secret, as in
// `console.log("Token:", token)`
function isNameOfSecret(message: string, rest: readonly unknown[]) {
    const [name = ""] =
        /[\w-]{1,80}(?=\W{0,3}$)/.exec(message.slice(-100)) ?? []
    return typeof rest[0] === "string" && isSecretBeside(name, rest[0])
}

function fieldsBeside(rest: readonly unknown[], work: Work) {
    const [only] = rest
    if (rest.length === 0) {
        return {}
    } else if (rest.length > 1) {
        return { details: plain(rest, work) }
    } else if (only instanceof Error) {
        return { error: plain(only, work) }
    } else if (!isFields(only)) {
        return { details: plain(only, work) }
    } else {
        const fields = plain(only, work)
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

// A field named like one of the line's own is kept in `details`, beside
// whatever's there already
function withoutOwn(fields: Record<string, unknown>) {
    const named = Object.entries(fields)
    const own = named.filter(([name]) => OWN_FIELDS.includes(name))
    const { details, ...rest } = Object.fromEntries(
        named.filter(([name]) => !OWN_FIELDS.includes(name))
    )
    if (own.length === 0) {
        return fields
    } else {
        return {
            ...rest,
            details: {
                ...(isFields(details) || details === undefined
                    ? details
                    : { details }),
                ...Object.fromEntries(own)
            }
        }
    }
}

/**
 * The line for what `console[level]` was given, with the trace it's in, if
 * any: at most LINE_AT_MOST characters, on one line whatever's in it.
 * `whole` is what was given, if it's been read already.
 */
export function logLine(
    level: LogLevel,
    logged: readonly unknown[],
    { trace_id, whole }: { trace_id?: string; whole?: Logged } = {}
) {
    const { message, fields } = whole ?? read(logged)
    const own = { level: level === "log" ? "info" : level, trace_id }
    return JSON.stringify({
        level: own.level,
        ...fittedFields(
            { message, ...fields },
            LINE_AT_MOST - JSON.stringify(own).length
        ),
        trace_id
    })
}
