import { isSecretName, SECRET, scrubText } from "./secrets.ts"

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
// its values
const FAILED_QUERY = /Failed query: ([\s\S]*?)\nparams: /g

/**
 * `text` with its secrets replaced, a failed query's values among them:
 * from the first statement that may hold one, what's after `params:` goes
 * whole, since a value can hold a line of its own.
 */
export function scrub(text: string) {
    for (const found of text.matchAll(FAILED_QUERY)) {
        if (mayHoldSecrets(found[1] ?? "")) {
            const values = found.index + found[0].length
            return `${scrubText(text.slice(0, values))}${SECRET}`
        }
    }
    return scrubText(text)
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

/** Where an error was thrown: its stack's first lines, without its message. */
export function stackOf(error: Error) {
    return (error.stack ?? "")
        .split("\n")
        .filter((line) => /^\s+at .*[)\d]$/.test(line))
        .slice(0, 10)
        .map((line) => line.trim())
        .join("\n")
}

/**
 * An error as a trace keeps it: a failed query with Postgres's own words
 * first, then its statement and the values it was sent, and anything else
 * with its secrets replaced.
 */
export function explained(error: unknown): Error {
    if (!(error instanceof Error)) {
        return new Error(scrub(String(error)))
    }
    const kept = new Error(
        scrub(
            isFailedQuery(error)
                ? `${saidByPostgres(error)}\n${error.message}`
                : error.message
        )
    )
    kept.name = error.name
    kept.stack = `${kept.name}: ${kept.message}\n${stackOf(error).replace(/^/gm, "    ")}`
    return kept
}
