import { withoutLinks } from "./links.ts"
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
        (onOneLine(statement).match(/\w+/g) ?? []).some(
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
        mayHoldSecrets(withoutReadColumns(onOneLine(statement)))
    )
}

// A statement on one line, as it was before JSON escaped it, however many
// times: `\n` before a word would be read as a part of it
function onOneLine(statement: string) {
    return statement
        .replace(/\\{1,20}"/g, '"')
        .replace(/(?:\\{1,20}[nrt]|\s){1,1000}/g, " ")
}

// A list of columns, by name alone, quoted or not, since anything else in
// one, like `"key" is not distinct from $1`, can be sent a value
const COLUMN = String.raw`[\w".]+(?: as [\w"]+)?`
const COLUMNS = `${COLUMN}(?:, ${COLUMN})*`

// What a query reads, up to its table, which a list of values or a
// function's answer isn't, and what a write answers with
const READ = new RegExp(
    `^(?:Failed query: )?select (?:distinct )?${COLUMNS} from (?!lateral )(?=[\\w".]+(?: (?!\\()|$))`
)
const ANSWERED = new RegExp(` returning ${COLUMNS} ?$`)

// A write that names each column it's sent a value for: what's in the
// brackets starts with a name, and another one or the end after it, where
// another query's words have a space
const NAMES_COLUMNS =
    /^(?:Failed query: )?(?:insert into [\w".]+ \( ?[\w"]+ ?[,)]|update |delete from )/i

// What puts one query's rows with another's, whose values are then for the
// columns the first one reads
const JOINS_ROWS = /\b(?:union|intersect|except)\b/i

// A statement without the columns it only reads, wherever it's certain that
// it does
function withoutReadColumns(statement: string) {
    if (NAMES_COLUMNS.test(statement)) {
        return statement.replace(ANSWERED, "")
    } else {
        return JOINS_ROWS.test(statement)
            ? statement
            : statement.replace(READ, "")
    }
}

// A failed query in a text, as its message says it: the statement, then
// its values, on a line of their own, which JSON writes as `\n`
const FAILED_QUERY = "Failed query: "
const VALUES = /(?:\n|\\n)params: /g

/**
 * `text` with its secrets replaced, a failed query's values among them, and
 * each link in the values it keeps cut to its site (./links.ts), since a
 * message being saved is one of them.
 */
export function scrub(text: string) {
    const kept = withoutSecrets(text)
    const statement = kept.indexOf(FAILED_QUERY)
    VALUES.lastIndex = statement
    if (statement === -1 || VALUES.exec(kept) === null) {
        return kept
    }
    const values = VALUES.lastIndex
    return `${kept.slice(0, values)}${withoutLinks(kept.slice(values))}`
}

// From the first statement that may be sent a secret, what's after
// `params:` goes whole, since a value can hold a line of its own
function withoutSecrets(text: string) {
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

// The two of them that quote the row, how much of one is read, a little
// less than a line keeps of a text (./plain.ts), and how one starts that
// quotes all of it, with columns the statement never named, whichever they
// are
const QUOTING_FIELDS = ["detail", "where"]
const QUOTED_AT_MOST = 1900
const WHOLE_ROW = "Failing row contains"

export function isPostgresError(error: Error) {
    return "severity" in error && "routine" in error && "code" in error
}

/**
 * What Postgres said, field by field, without what it quotes of a row that
 * may hold a secret, or a link's way in.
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
            QUOTING_FIELDS.includes(name)
                ? quotedRow(String(said.get(name)), secret)
                : said.get(name)
        ])
    )
}

// The columns a taken value is for, as Postgres names them before it, which
// can be ones the statement didn't: `Key (email)=(…) already exists.`
const KEY = /^Key \((.{1,1000}?)\)=\(/

function quotedRow(said: string, secret: boolean) {
    const [, columns = ""] = KEY.exec(said) ?? []
    // Where it quotes a part of a value, `...` stands for what came before,
    // which can be a link's start
    return secret || said.startsWith(WHOLE_ROW) || mayHoldSecrets(columns)
        ? SECRET
        : withoutLinks(
              scrubbedTo(QUOTED_AT_MOST, said).replace(/\.\.\.[^\s"]+/g, "...")
          )
}

/** Postgres's own words for a failed query. */
export function saidByPostgres(error: FailedQuery) {
    const said = error.cause
    return said instanceof Error
        ? postgresWords(
              messageOf(said),
              codeOf(said),
              mayHoldSecrets(error.query)
          )
        : "The query failed"
}

/**
 * What an error says, and Postgres's own, on its own, without what it
 * quotes: the statement that would say whether that's a secret isn't there.
 */
export function saidBy(error: Error) {
    return isPostgresError(error) && !isFailedQuery(error)
        ? postgresWords(messageOf(error), codeOf(error), true)
        : messageOf(error)
}

/**
 * The first `most` characters of `text`, what `error` says, as `scrubbedTo`
 * keeps them. Postgres quotes what it was being given to save, whole, so
 * its words have each link cut to its site, once they're no longer than
 * what's kept. A failed query's own message, where the text ends with it,
 * has its values' cut already, and `orders.total/100` in its statement
 * isn't one.
 */
export function saidTo(
    most: number,
    error: Error,
    text: string,
    work = lineWork()
) {
    const kept = scrubbedTo(most, text, work)
    if (!isFailedQuery(error) && !isPostgresError(error)) {
        return kept
    }
    const message = messageOf(error)
    const own = message.startsWith(FAILED_QUERY) && text.endsWith(message)
    const before = own ? text.slice(0, -message.length) : text
    // Its message starts at the first of these past the ones before it,
    // which a value can have in it too
    const parts = kept.split(FAILED_QUERY)
    const start = before.split(FAILED_QUERY).length
    const words = withoutLinks(parts.slice(0, start).join(FAILED_QUERY))
    return [words, ...parts.slice(start)].join(FAILED_QUERY)
}

/** Postgres's code for an error of its own. */
export function codeOf(error: Error) {
    return "code" in error ? String(error.code) : ""
}

/**
 * Whether Postgres quotes a value in its words by the code it gives: for
 * data it couldn't read, from 22000, but for bytes that aren't text, where
 * what's quoted is the name of an encoding.
 */
export function quotesAValue(code: string) {
    return code.startsWith("22") && code !== "22021"
}

/**
 * Postgres's words, `message`, without what they quote, where that's a
 * value that may be a `secret`.
 */
export function postgresWords(message: string, code: string, secret: boolean) {
    const quoted = message.indexOf('"')
    if (!secret || !quotesAValue(code) || quoted === -1) {
        return message
    }
    const closed = message.lastIndexOf('"')
    const after = closed === quoted ? "" : message.slice(closed + 1)
    return `${message.slice(0, quoted)}${SECRET}${after}`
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

// What a stack can say before its error's message: the error's name
const NAME_AT_MOST = 200

/**
 * Where an error was thrown: its stack's first lines, without its message,
 * whose own lines can look like one of them.
 */
export function stackOf(error: Error, work = lineWork()) {
    const lines = afterMessage(error)
        .filter(isFrame)
        .slice(0, 10)
        .map((line) => line.trim())
        .join("\n")
    return spend(work, "read", lines.length) ? scrub(lines) : UNREAD
}

// A stack from the end of its error's message, which can be of any length,
// and from its last line that isn't a place in the code, since a message
// changed after the stack was first read isn't the one the stack has
function afterMessage(error: Error) {
    const stack = textOf(() => error.stack)
    const message = messageOf(error)
    const said = stack.slice(0, NAME_AT_MOST + message.length).indexOf(message)
    const after = said === -1 ? stack : stack.slice(said + message.length)
    const lines = after.slice(-STACK_AT_MOST).trimEnd().split("\n")
    const places = lines.map((line) => /^\s{1,20}at /.test(line))
    return lines.slice(places.lastIndexOf(false) + 1)
}

function isFrame(line: string) {
    return /^\s{1,20}at .{1,500}[)\d]$/.test(line)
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
    const kept = new Error(
        saidTo(
            EXPLAINED,
            error,
            isFailedQuery(error)
                ? `${saidByPostgres(error)}\n${messageOf(error)}`
                : saidBy(error)
        )
    )
    kept.name = nameOf(error)
    kept.stack = `${kept.name}: ${kept.message}\n${stackOf(error).replace(/^/gm, "    ")}`
    return kept
}
