import { isSecretName, SECRET } from "./names.ts"
import { hasSixDigits, isAboutACode, withoutSixDigits } from "./numbers.ts"
import { scrubText } from "./secrets.ts"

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

/**
 * Whether a statement could be sent a secret: it names a schema, a table or
 * a column that keeps one. Its values can't be told apart by the column
 * each is for, so none of them is logged.
 */
export function mayHoldSecrets(statement: string) {
    return (statement.match(/\w+/g) ?? []).some(
        (word) =>
            SECRET_SCHEMAS.has(word) ||
            SECRET_COLUMNS.has(word) ||
            isSecretName(word)
    )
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
        } else if (mayHoldSecrets(text.slice(statement, values.index))) {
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
 * megabytes costs no more than a short one.
 */
export function scrubbedTo(most: number, text: string) {
    if (text.length <= most + READ_PAST) {
        const kept = scrub(text)
        return kept.length <= most ? kept : cutTo(most, kept, text)
    }
    const read = text.slice(0, most + READ_PAST)
    const sure = read.replace(CUT_OFF, "")
    const start = scrub(sure)
    const kept =
        hasSixDigits(start) && isAboutACode(text.slice(0, ABOUT_WITHIN))
            ? withoutSixDigits(start)
            : start
    // With no long key at the end, a short one could still be there
    const dropped = sure.length < read.length ? 0 : DROPPED
    return cutTo(Math.min(most, kept.length - dropped), kept, text)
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
        return said.message.replace(/"[\s\S]*"/, SECRET)
    } else {
        return said.message
    }
}

/**
 * Where an error was thrown: its stack's first lines, without its message,
 * and without a secret in a line of the message that looks like one.
 */
export function stackOf(error: Error) {
    return scrub(
        String(error.stack ?? "")
            .split("\n")
            .filter((line) => /^\s{1,20}at .{1,500}[)\d]$/.test(line))
            .slice(0, 10)
            .map((line) => line.trim())
            .join("\n")
    )
}

// The most of an error a trace keeps: Railway cuts an attribute at 16 KiB
const EXPLAINED = 8 * 1024

/**
 * An error as a trace keeps it: a failed query with Postgres's own words
 * first, then its statement and the values it was sent, and anything else
 * with its secrets replaced.
 */
export function explained(error: unknown): Error {
    if (!(error instanceof Error)) {
        return new Error(scrubbedTo(EXPLAINED, String(error)))
    }
    const kept = new Error(
        scrubbedTo(
            EXPLAINED,
            isFailedQuery(error)
                ? `${saidByPostgres(error)}\n${error.message}`
                : error.message
        )
    )
    kept.name = error.name
    kept.stack = `${kept.name}: ${kept.message}\n${stackOf(error).replace(/^/gm, "    ")}`
    return kept
}
