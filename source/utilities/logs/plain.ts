import {
    isFailedQuery,
    isPostgresError,
    mayHoldSecrets,
    postgresFields,
    saidByPostgres,
    scrub,
    stackOf
} from "./errors.ts"
import {
    isCard,
    isLoginCode,
    isSecretName,
    isSecretsName,
    SECRET
} from "./secrets.ts"

// What's logged beside a message, made plain JSON: an error with its cause,
// a date, a body someone sent, whatever it is, with its secrets replaced
// (./secrets.ts) and its long parts cut, so a line stays readable and
// cheap. Node runs this file from source, for source/tracing.ts, so it
// imports nothing by `@/`.

/** How much of a value is kept. */
export type Limits = {
    /** The characters of a text */
    text: number
    /** The items of a list, and the fields of an object */
    items: number
    /** How deep an object goes */
    depth: number
}

/** What a log's line keeps: an email or a webhook whole, unless it's long. */
export const LIMITS: Limits = { text: 2000, items: 30, depth: 7 }

// The most of a text that's read at all, so a body of megabytes costs
// nothing to log
const READ_AT_MOST = 32 * 1024

// The most of one that's read as JSON, which has to be whole
const PARSED_AT_MOST = 256 * 1024

/** `value` as plain JSON, its secrets replaced and its long parts cut. */
export function plain(value: unknown, limits: Limits = LIMITS): unknown {
    return copied(value, limits, [])
}

// `inside` holds the objects this one is in, so one that holds itself ends
function copied(value: unknown, limits: Limits, inside: object[]): unknown {
    if (typeof value === "string") {
        return copiedText(value, limits, inside)
    } else if (typeof value === "number") {
        return copiedNumber(value)
    } else if (typeof value === "bigint" || typeof value === "symbol") {
        return cutText(scrub(String(value)), limits)
    } else if (typeof value === "function") {
        return `[function ${value.name}]`
    } else if (typeof value !== "object" || value === null) {
        return value
    } else if (inside.includes(value)) {
        return "[itself]"
    } else if (inside.length >= limits.depth) {
        return Array.isArray(value) ? "[a list]" : "[an object]"
    } else {
        return copiedObject(value, limits, [...inside, value])
    }
}

function copiedNumber(value: number) {
    if (!Number.isFinite(value)) {
        return String(value)
    } else {
        return isCard(String(value)) ? SECRET : value
    }
}

// A text, or, for one that's JSON, what it says: a webhook's body can be
// searched by its own fields then, and its secrets are found by name
function copiedText(value: string, limits: Limits, inside: object[]) {
    const parsed = /^\s*[[{]/.test(value) ? parsedJson(value) : undefined
    if (parsed !== undefined && inside.length < limits.depth) {
        return copied(parsed, limits, inside)
    } else {
        return cutText(scrub(readable(value)), limits, value.length)
    }
}

function parsedJson(value: string): unknown {
    if (value.length > PARSED_AT_MOST) {
        return undefined
    }
    try {
        return JSON.parse(value)
    } catch {
        return undefined
    }
}

// As much of a text as is read, without the word it was cut in, which
// could be the start of a token no longer the shape of one
function readable(value: string) {
    return value.length > READ_AT_MOST
        ? value.slice(0, READ_AT_MOST).replace(/\S*$/, "")
        : value
}

function cutText(text: string, limits: Limits, length = text.length) {
    return text.length > limits.text || length > READ_AT_MOST
        ? `${text.slice(0, limits.text)}… (${length} characters)`
        : text
}

function copiedObject(value: object, limits: Limits, inside: object[]) {
    if (value instanceof Error) {
        return copiedError(value, limits, inside)
    } else if (Array.isArray(value) || value instanceof Set) {
        const items = [...value]
        const kept = items
            .slice(0, limits.items)
            .map((item) => copied(item, limits, inside))
        return items.length > limits.items
            ? [...kept, `… (${items.length} in all)`]
            : kept
    } else if (value instanceof Date) {
        return Number.isNaN(value.getTime())
            ? "Invalid Date"
            : value.toISOString()
    } else if (value instanceof URL) {
        return cutText(scrub(value.href), limits)
    } else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
        return `[${value.byteLength} bytes]`
    } else if (value instanceof Request) {
        return { method: value.method, url: scrub(value.url) }
    } else if (value instanceof Response) {
        return { status: value.status, url: scrub(value.url) }
    } else if ("toJSON" in value && typeof value.toJSON === "function") {
        return copied(value.toJSON(), limits, inside)
    } else {
        return copiedFields(fieldsOf(value), limits, inside)
    }
}

function fieldsOf(value: object): [string, unknown][] {
    if (
        value instanceof Map ||
        value instanceof Headers ||
        value instanceof URLSearchParams ||
        value instanceof FormData
    ) {
        return [...value].map(([name, held]) => [String(name), held])
    } else {
        return Object.entries(value)
    }
}

// An object's fields, each by its name first: a secret's goes whatever it
// holds, and a count of them, like `tokens: 512`, stays
function copiedFields(
    fields: [string, unknown][],
    limits: Limits,
    inside: object[]
) {
    const kept = fields
        .filter(([, held]) => held !== undefined)
        .slice(0, limits.items)
        .map(([name, held]) => [
            scrub(name.slice(0, 200)),
            hidden(name, held) ? SECRET : copied(held, limits, inside)
        ])
    if (fields.length > limits.items) {
        kept.push(["…", `${fields.length} fields in all`])
    }
    return Object.fromEntries(kept)
}

function hidden(name: string, held: unknown) {
    if (held === null || held === "" || typeof held === "boolean") {
        return false
    } else if (isSecretsName(name)) {
        return typeof held === "string" || Array.isArray(held)
    } else {
        return (
            isSecretName(name) ||
            ((typeof held === "string" || typeof held === "number") &&
                isLoginCode(name, String(held)))
        )
    }
}

// An error by what helps: its name, what it says, where it was thrown, what
// it carries, like a service's status, and what caused it. A failed query
// is Postgres's own words, its statement and the values it was sent
function copiedError(error: Error, limits: Limits, inside: object[]): unknown {
    const stack = scrub(stackOf(error))
    if (isFailedQuery(error)) {
        const secret = mayHoldSecrets(error.query)
        const said = error.cause
        return {
            name: error.name,
            message: cutText(scrub(saidByPostgres(error)), limits),
            ...(said instanceof Error
                ? copiedObjectFields(
                      postgresFields(said, secret),
                      limits,
                      inside
                  )
                : {}),
            query: cutText(error.query, limits),
            params: secret ? SECRET : copied(error.params, limits, inside),
            stack
        }
    }
    const carried = isPostgresError(error)
        ? postgresFields(error, false)
        : { ...error }
    return {
        ...copiedObjectFields(carried, limits, inside),
        name: error.name,
        message: cutText(scrub(readable(error.message)), limits),
        stack,
        ...(error.cause === undefined
            ? {}
            : { cause: copied(error.cause, limits, inside) })
    }
}

function copiedObjectFields(value: object, limits: Limits, inside: object[]) {
    return copiedFields(Object.entries(value), limits, inside)
}
