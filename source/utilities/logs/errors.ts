import { isSecretName, SECRET } from "./names.ts"
import { hasSixDigits, isAboutACode, withoutSixDigits } from "./numbers.ts"
import { scrubText } from "./secrets.ts"
import { lineWork, spend, UNREAD, type Work } from "./work.ts"

// An error as the logs and the traces say it. Node runs this file from
// source, for source/tracing.ts, so it imports nothing by `@/`, and knows a
// failed query by its fields rather than Drizzle's class, which the build
// has a copy of its own of.

/**
 * A query Postgres refused, as Drizzle throws it (`DrizzleQueryError`): its
 * statement, the values it was sent, and Postgres's own error.
 */
export type FailedQuery = Error & { query: string; params: unknown[] }

export function isFailedQuery(error: Error): error is FailedQuery {
    return (
        "query" in error &&
        typeof error.query === "string" &&
        "params" in error &&
        Array.isArray(error.params)
    )
}

// The schemas of what lets someone in, and of the machinery, whose tables
// keep webhooks' headers and the push keys (source/database/schema/)
const SECRET_SCHEMAS = new Set(["auth", "internal"])

// Columns whose name alone wouldn't say they hold a secret
const SECRET_COLUMNS = new Set(["headers", "endpoint"])

// How a column's name starts when it says whether, so it holds a yes or a
// no, whatever it's about: `via_token`, `has_password`
const YES_OR_NO = /^(?:has|is|via)_/

// The longest a statement is read, which one that writes many rows passes
const STATEMENT_AT_MOST = 16 * 1024

/**
 * Whether what a statement is about could be a secret: it names a schema, a
 * table or a column that keeps one, or it's too long to be read. Postgres
 * can quote any of the row then.
 */
export function mayHoldSecrets(statement: string) {
    return (
        statement.length > STATEMENT_AT_MOST ||
        (statement.match(/\w+/g) ?? []).some(
            (word) =>
                SECRET_SCHEMAS.has(word) ||
                SECRET_COLUMNS.has(word) ||
                (isSecretName(word) && !YES_OR_NO.test(word))
        )
    )
}

/**
 * Whether a statement could have been sent a secret among its values. They
 * can't be told apart by the column each is for, since the message has them
 * with a comma between and any of them can hold one, so it's all of them or
 * none. A column it only reads was sent nothing, so it isn't counted.
 */
export function maySendSecrets(statement: string) {
    return (
        statement.length > STATEMENT_AT_MOST ||
        mayHoldSecrets(withoutReadColumns(statement))
    )
}

// The columns a query reads, up to its table's name, and a list of columns
// to its end. Only their names, quoted or not, since an expression can be
// sent a value
const READ = /^(?:Failed query: )?select [\w"\\., ]+? from /
const COLUMNS = /^[\w"\\., ]*$/
const RETURNING = " returning "

// A statement without the columns it only reads, a query's and what a write
// answers with: a list with anything but names in it stays
function withoutReadColumns(statement: string) {
    const returning = statement.lastIndexOf(RETURNING)
    const written =
        returning !== -1 &&
        COLUMNS.test(statement.slice(returning + RETURNING.length))
            ? statement.slice(0, returning)
            : statement
    return written.replace(READ, "")
}

// A failed query in a text, as its message says it: the statement, then
// its values, on a line of their own, which JSON writes as `\n`
const FAILED_QUERY = "Failed query: "
const VALUES = /(?:\n|\\n)params: /g

/**
 * `text` with its secrets replaced, a failed query's values among them:
 * from the first statement that may hold one, what's after `params:` goes
 * whole, since a value can hold a line of its own.
 */
export function scrub(text: string) {
    let statement = text.indexOf(FAILED_QUERY)
    VALUES.lastIndex = statement
    while (statement !== -1) {
        const values = VALUES.exec(text)
        if (values === null) {
            break
        } else if (maySendSecrets(text.slice(statement, values.index))) {
            return `${scrubText(text.slice(0, VALUES.lastIndex))}${SECRET}`
        }
        statement = text.indexOf(FAILED_QUERY, VALUES.lastIndex)
    }
    return scrubText(text)
}

// How much past what's kept of a text is read, so a secret where it's cut
// is still whole when it's looked for, and how much of the end of what was
// read is dropped, where half of one could be
export const READ_PAST = 1000
const DROPPED = 200

// How far a text is looked through for what it's about, if there's a code
// in the start of it: an email can say so after a page of styles
const ABOUT_WITHIN = 32 * 1024

// What a long key's start is where it's cut: nothing else shows it's one
const CUT_OFF = /(?<![\w+/=-])[\w+/=-]{40,}$/

/**
 * The first `most` characters of `text`, its secrets replaced, and how long
 * it was if that isn't all of it. What's past them isn't read, so a body of
 * megabytes costs no more than a short one, and what it costs comes out of
 * `work`: with too little of that left, none of it is.
 */
export function scrubbedTo(most: number, text: string, work = lineWork()) {
    if (!spend(work, "read", Math.min(text.length, most + READ_PAST))) {
        return `… (${text.length} characters, not read)`
    } else if (text.length <= most + READ_PAST) {
        const kept = scrub(text)
        return kept.length <= most ? kept : cutTo(most, kept, text)
    }
    const read = text.slice(0, most + READ_PAST)
    const sure = read.replace(CUT_OFF, "")
    const start = scrub(sure)
    const kept =
        hasSixDigits(start) && couldBeAboutACode(text, work)
            ? withoutSixDigits(start)
            : start
    // With no long key at the end, a short one could still be there
    const dropped = sure.length < read.length ? 0 : DROPPED
    return cutTo(Math.min(most, kept.length - dropped), kept, text)
}

function couldBeAboutACode(text: string, work: Work) {
    const start = text.slice(0, ABOUT_WITHIN)
    return !spend(work, "skimmed", start.length) || isAboutACode(start)
}

function cutTo(most: number, kept: string, whole: string) {
    return `${kept.slice(0, Math.max(0, most))}… (${whole.length} characters)`
}

// What Postgres's error says that helps: the rest is where in Postgres's
// own source it was raised
const POSTGRES_FIELDS = [
    "code",
    "detail",
    "hint",
    "where",
    "schema",
    "table",
    "column",
    "constraint"
]

// The two of them that quote the row
const QUOTING_FIELDS = ["detail", "where"]

export function isPostgresError(error: Error) {
    return "severity" in error && "routine" in error && "code" in error
}

/**
 * What Postgres said, field by field, without what it quotes of a row that
 * may hold a secret.
 */
export function postgresFields(error: Error, hidden: boolean) {
    const said = new Map<string, unknown>(Object.entries(error))
    const secret =
        hidden ||
        SECRET_SCHEMAS.has(String(said.get("schema"))) ||
        isSecretName(String(said.get("column")))
    return Object.fromEntries(
        POSTGRES_FIELDS.filter(
            (name) => said.get(name) !== undefined && said.get(name) !== null
        ).map((name) => [
            name,
            secret && QUOTING_FIELDS.includes(name) ? SECRET : said.get(name)
        ])
    )
}

/**
 * Postgres's own words for a failed query. For data it couldn't read (its
 * codes from 22000), they quote the value, so a statement that may hold a
 * secret is said without what's quoted.
 */
export function saidByPostgres(error: FailedQuery) {
    const said = error.cause
    if (!(said instanceof Error)) {
        return "The query failed"
    } else if (
        mayHoldSecrets(error.query) &&
        "code" in said &&
        String(said.code).startsWith("22")
    ) {
        const message = messageOf(said)
        const quoted = message.indexOf('"')
        const closed = message.lastIndexOf('"')
        const after = closed === quoted ? "" : message.slice(closed + 1)
        return quoted === -1
            ? message
            : `${message.slice(0, quoted)}${SECRET}${after}`
    } else {
        return messageOf(said)
    }
}

/**
 * What an error says, as text: nothing makes it one, and a service's error
 * can have an object there, or something that throws as it's read.
 */
export function messageOf(error: Error) {
    return textOf(() => error.message)
}

/** An error's name, which isn't always a text either. */
export function nameOf(error: Error) {
    return textOf(() => error.name).slice(0, 100)
}

function textOf(read: () => unknown) {
    try {
        const said = read()
        return typeof said === "string"
            ? said
            : (JSON.stringify(said) ?? String(said))
    } catch {
        return "[unreadable]"
    }
}

// The most of a stack that's read: ten lines are hardly a tenth of it
const STACK_AT_MOST = 16 * 1024

/**
 * Where an error was thrown: its stack's first lines, without its message,
 * and without a secret in a line of the message that looks like one.
 */
export function stackOf(error: Error, work = lineWork()) {
    // Where it was thrown comes last, after a message of any length
    const lines = textOf(() => error.stack)
        .slice(-STACK_AT_MOST)
        .split("\n")
        .filter((line) => /^\s{1,20}at .{1,500}[)\d]$/.test(line))
        .slice(0, 10)
        .map((line) => line.trim())
        .join("\n")
    return spend(work, "read", lines.length) ? scrub(lines) : UNREAD
}

// The most of an error a trace keeps: Railway cuts an attribute at 16 KiB
const EXPLAINED = 8 * 1024

/**
 * An error as a trace keeps it: a failed query with Postgres's own words
 * first, then its statement and the values it was sent, and anything else
 * with its secrets replaced. It never throws: one that can't be read is
 * said to be, so what went wrong isn't lost to how it was said.
 */
export function explained(error: unknown): Error {
    try {
        return error instanceof Error
            ? explainedError(error)
            : new Error(
                  scrubbedTo(
                      EXPLAINED,
                      textOf(() => error)
                  )
              )
    } catch {
        return new Error("An error that can't be read")
    }
}

function explainedError(error: Error) {
    const message = messageOf(error)
    const kept = new Error(
        scrubbedTo(
            EXPLAINED,
            isFailedQuery(error)
                ? `${saidByPostgres(error)}\n${message}`
                : message
        )
    )
    kept.name = nameOf(error)
    kept.stack = `${kept.name}: ${kept.message}\n${stackOf(error).replace(/^/gm, "    ")}`
    return kept
}
