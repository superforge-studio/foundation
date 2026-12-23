import { besideOf } from "./beside.ts"
import {
    codeOf,
    isFailedQuery,
    isPostgresError,
    mayHoldSecrets,
    maySendSecrets,
    nameOf,
    postgresFields,
    quotesAValue,
    saidBy,
    saidByPostgres,
    saidTo,
    scrubbedTo,
    stackOf
} from "./errors.ts"
import { withoutLinks } from "./links.ts"
import {
    isSecretName,
    isSecretParameter,
    isSecretsName,
    SECRET
} from "./names.ts"
import { isCard, withoutSixDigits } from "./numbers.ts"
import { EACH, lineWork, spend, UNREAD, type Work } from "./work.ts"

// What's logged beside a message, made plain JSON: an error with its cause,
// a date, a body someone sent, whatever it is, with its secrets replaced
// (./secrets.ts) and its long parts cut, so a line stays readable and
// cheap: everything read here comes out of the line's work (./work.ts).
// Node runs this file from source, for source/tracing.ts, so it imports
// nothing by `@/`.

/** The most of a text that's kept, in characters. */
export const TEXT_AT_MOST = 2000

// The items kept of a list, and the fields of an object, and how deep one
// goes
const ITEMS = 30
const DEPTH = 7

// The fields of an object that are looked at for what they say of the ones
// kept, like a `name` beside a `value`
const LOOKED_AT = 100

// What stands for a value that throws when it's read
const UNREADABLE = "[unreadable]"

// How long a text is and still counts as short, like an address or an ID:
// an object's short values are read before its long ones, so a long one
// never leaves them out
const SHORT = 200

// A value being read: the work left for it, and the objects the part being
// read is in, so one that holds itself ends
type Reading = { work: Work; inside: readonly object[] }

// The first of something's items, or of its fields, and how many it has in
// all, where that's known without going through them
type First<Item> = { first: Item[]; count: number | undefined }
type Field = [name: string, held: unknown]

/**
 * `value` as plain JSON, its secrets replaced and its long parts cut, for
 * as much as `work` pays for.
 */
export function plain(value: unknown, work = lineWork()): unknown {
    return copied(value, { work, inside: [] })
}

function copied(value: unknown, reading: Reading): unknown {
    const { work, inside } = reading
    if (!spend(work, "read", EACH)) {
        return UNREAD
    } else if (typeof value === "string") {
        return copiedText(value, reading)
    } else if (typeof value === "number") {
        return copiedNumber(value)
    } else if (typeof value === "bigint" || typeof value === "symbol") {
        return cut(String(value), work)
    } else if (typeof value === "function") {
        return "[function]"
    } else if (typeof value !== "object" || value === null) {
        return value
    } else if (inside.includes(value)) {
        return "[itself]"
    } else if (inside.length >= DEPTH) {
        return Array.isArray(value) ? "[a list]" : "[an object]"
    }
    try {
        return copiedObject(value, { work, inside: [...inside, value] })
    } catch {
        // One that throws as it's read costs itself, not what's beside it
        return UNREADABLE
    }
}

// As much of a text as is kept, without its secrets
function cut(text: string, work: Work, most = TEXT_AT_MOST) {
    return scrubbedTo(most, text, work)
}

function copiedNumber(value: number) {
    if (!Number.isFinite(value)) {
        return String(value)
    } else {
        return isCard(String(value)) ? SECRET : value
    }
}

// A text, or, for one that's JSON, what it says: a webhook's body can be
// searched by its own fields then, and its secrets are found by name. A
// field can say what one long before it is, so JSON is read whole or, past
// what there's the work for, not at all
function copiedText(value: string, reading: Reading) {
    const { work, inside } = reading
    if (!/^\s{0,1000}[[{]/.test(value) || inside.length >= DEPTH) {
        return cut(value, work)
    } else if (!spend(work, "skimmed", value.length)) {
        return `… (${value.length} characters of JSON, not read)`
    }
    const parsed = parsedJson(value)
    return parsed === undefined ? cut(value, work) : copied(parsed, reading)
}

function parsedJson(value: string): unknown {
    try {
        return JSON.parse(value)
    } catch {
        return undefined
    }
}

function copiedObject(value: object, reading: Reading) {
    const { work } = reading
    if (value instanceof Error) {
        return copiedError(value, reading)
    } else if (Array.isArray(value)) {
        const first = value.slice(0, ITEMS)
        return copiedList({ first, count: value.length }, reading)
    } else if (value instanceof Set) {
        const first = firstOf(value, ITEMS)
        return copiedList({ first, count: value.size }, reading)
    } else if (value instanceof Date) {
        return Number.isNaN(value.getTime())
            ? "Invalid Date"
            : value.toISOString()
    } else if (value instanceof URL) {
        return cut(value.href, work)
    } else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
        return `[${value.byteLength} bytes]`
    } else if (value instanceof Request) {
        return { method: value.method, url: cut(value.url, work) }
    } else if (value instanceof Response) {
        return { status: value.status, url: cut(value.url, work) }
    } else if ("toJSON" in value && typeof value.toJSON === "function") {
        return copied(value.toJSON(), reading)
    } else if (value instanceof URLSearchParams) {
        return copiedFields(named(value), reading, isSecretParameter)
    } else if (
        value instanceof Map ||
        value instanceof Headers ||
        value instanceof FormData
    ) {
        return copiedFields(named(value), reading)
    } else {
        return copiedFields(fieldsOf(value), reading)
    }
}

// The first `most` of what's gone through one by one, without the rest
function firstOf<Item>(items: Iterable<Item>, most: number) {
    const first: Item[] = []
    for (const item of items) {
        if (first.length === most) {
            break
        }
        first.push(item)
    }
    return first
}

// The fields of something that lists each by its name and value
function named(entries: Iterable<[unknown, unknown]>): First<Field> {
    const found = firstOf(entries, LOOKED_AT + 1)
    return {
        first: found
            .slice(0, LOOKED_AT)
            .map(([name, held]) => [String(name), held]),
        count: found.length > LOOKED_AT ? undefined : found.length
    }
}

function fieldsOf(value: object): First<Field> {
    const names = Object.keys(value)
    return {
        first: names
            .slice(0, LOOKED_AT)
            .map((name) => [name, heldBy(value, name)]),
        count: names.length
    }
}

// What a field holds, whose getter can throw
function heldBy(value: object, name: string): unknown {
    try {
        return Reflect.get(value, name)
    } catch {
        return UNREADABLE
    }
}

function copiedList({ first, count = 0 }: First<unknown>, reading: Reading) {
    const [name, value] = first
    if (
        count === 2 &&
        typeof name === "string" &&
        typeof value === "string" &&
        isSecretName(name)
    ) {
        // A name and its value, as `Object.entries` lists a header
        return [name, SECRET]
    }
    const kept: unknown[] = []
    for (const item of first) {
        // Past what's read, the rest are only counted
        if (reading.work.read >= EACH) {
            kept.push(copied(item, reading))
        }
    }
    return kept.length < count ? [...kept, `… (${count} in all)`] : kept
}

// An object's fields, each by its name first: a secret's goes whatever it
// holds, and a count of them, like `tokens: 512`, stays. The fields around
// one can say it holds one too (./beside.ts)
function copiedFields(
    { first, count }: First<Field>,
    reading: Reading,
    isSecret = isSecretName
): Record<string, unknown> {
    const in_all = `${count ?? `over ${LOOKED_AT}`} fields in all`
    if (!spend(reading.work, "read", first.length * EACH)) {
        return { "…": `${in_all}, not read` }
    }
    const beside = besideOf(first, first.length !== count)
    const said = first.filter(([, held]) => held !== undefined)
    const kept = said.slice(0, ITEMS)
    const values = new Map<string, unknown>()
    for (const [name, held] of [...kept].sort(shortFirst)) {
        const secret =
            holdsSecret(name, held, isSecret) || beside.isSecret(name, held)
        const value = secret ? SECRET : copied(held, reading)
        values.set(
            name,
            typeof value === "string" && beside.isAboutACode(name)
                ? withoutSixDigits(value)
                : value
        )
    }
    return Object.fromEntries([
        ...kept.map(([name]) => [
            copiedName(name, reading.work),
            values.get(name)
        ]),
        ...(kept.length === said.length && first.length === count
            ? []
            : [["…", in_all]])
    ])
}

function shortFirst([, one]: Field, [, other]: Field) {
    return Number(isShort(other)) - Number(isShort(one))
}

function isShort(held: unknown) {
    return typeof held === "string"
        ? held.length <= SHORT
        : typeof held !== "object" || held === null
}

// A field's name, which someone can write as they can its value, but for
// one that's plainly the code's
function copiedName(name: string, work: Work) {
    return /^[a-z][a-z_.]{0,39}$/i.test(name) ? name : cut(name, work, 100)
}

function holdsSecret(
    name: string,
    held: unknown,
    isSecret: (name: string) => boolean
) {
    if (held === null || held === "" || typeof held === "boolean") {
        return false
    } else if (isSecretsName(name)) {
        return typeof held !== "number"
    } else {
        return isSecret(name)
    }
}

// An error by what helps: its name, what it says, where it was thrown, what
// it carries, like a service's status, and what caused it. A failed query
// is Postgres's own words, its statement and the values it was sent
function copiedError(error: Error, reading: Reading): unknown {
    const { work } = reading
    if (isFailedQuery(error)) {
        const secret = mayHoldSecrets(error.query)
        const said = error.cause
        return {
            name: nameOf(error),
            message: saidTo(TEXT_AT_MOST, error, saidByPostgres(error), work),
            ...(said instanceof Error
                ? copiedFields(fieldsOf(postgresFields(said, secret)), reading)
                : {}),
            query: error.query.slice(0, TEXT_AT_MOST),
            params: maySendSecrets(error.query)
                ? SECRET
                : withoutLinksIn(copied(error.params, reading)),
            stack: stackOf(error, work)
        }
    }
    const message = saidTo(TEXT_AT_MOST, error, saidBy(error), work)
    const carried = isPostgresError(error)
        ? postgresFields(error, quotesAValue(codeOf(error)))
        : error
    return {
        ...copiedFields(fieldsOf(carried), reading),
        name: nameOf(error),
        message,
        stack: stackOf(error, work),
        // Which says nothing itself, for a connection tried at each address
        ...(error instanceof AggregateError
            ? { errors: copied(error.errors, reading) }
            : {}),
        ...(error.cause === undefined
            ? {}
            : { cause: copied(error.cause, reading) })
    }
}

// What a failed query was sent, once it's plain, with each link in it cut to
// its site: a message being saved is one of its values
function withoutLinksIn(value: unknown): unknown {
    if (typeof value === "string") {
        return withoutLinks(value)
    } else if (Array.isArray(value)) {
        return value.map(withoutLinksIn)
    } else if (typeof value === "object" && value !== null) {
        return Object.fromEntries(
            Object.entries(value).map(([name, held]) => [
                withoutLinks(name),
                withoutLinksIn(held)
            ])
        )
    } else {
        return value
    }
}
