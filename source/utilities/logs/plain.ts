import {
    isFailedQuery,
    isPostgresError,
    mayHoldSecrets,
    postgresFields,
    READ_PAST,
    saidByPostgres,
    scrubbedTo,
    stackOf
} from "./errors.ts"
import {
    isNamed,
    isNaming,
    isOAuth,
    isOAuthName,
    isSecretBeside,
    isSecretName,
    isSecretParameter,
    isSecretsName,
    SECRET
} from "./names.ts"
import {
    isAboutACode,
    isCard,
    isLoginCode,
    withoutSixDigits
} from "./numbers.ts"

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

// The most of a value that's read in all, in characters, each thing in it
// counting as a few: a body of a megabyte in a thousand pieces costs no
// more to log than a short one
const READ_AT_MOST = 32 * 1024
const EACH = 16

// The most of a text that's read as JSON, which has to be whole
const PARSED_AT_MOST = 256 * 1024

// What stands for whatever's past that
const UNREAD = "…"

// A value being read: how much of it is kept, how much more is read, and
// the objects the part being read is in, so one that holds itself ends
type Reading = {
    limits: Limits
    left: { characters: number }
    inside: readonly object[]
}

/** `value` as plain JSON, its secrets replaced and its long parts cut. */
export function plain(value: unknown, limits: Limits = LIMITS): unknown {
    return copied(value, {
        limits,
        left: { characters: READ_AT_MOST },
        inside: []
    })
}

function copied(value: unknown, reading: Reading): unknown {
    const { limits, left, inside } = reading
    left.characters -= EACH
    if (left.characters <= 0) {
        return UNREAD
    } else if (typeof value === "string") {
        return copiedText(value, reading)
    } else if (typeof value === "number") {
        return copiedNumber(value)
    } else if (typeof value === "bigint" || typeof value === "symbol") {
        return cut(String(value), reading)
    } else if (typeof value === "function") {
        return `[function ${value.name}]`
    } else if (typeof value !== "object" || value === null) {
        return value
    } else if (inside.includes(value)) {
        return "[itself]"
    } else if (inside.length >= limits.depth) {
        return Array.isArray(value) ? "[a list]" : "[an object]"
    } else {
        return copiedObject(value, { ...reading, inside: [...inside, value] })
    }
}

// As much of a text as is kept, without its secrets
function cut(text: string, { limits, left }: Reading, most = limits.text) {
    if (left.characters <= 0) {
        return UNREAD
    }
    left.characters -= Math.min(text.length, most + READ_PAST)
    return scrubbedTo(most, text)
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
function copiedText(value: string, reading: Reading) {
    const parsed = /^\s{0,8}[[{]/.test(value) ? parsedJson(value) : undefined
    return parsed !== undefined && reading.inside.length < reading.limits.depth
        ? copied(parsed, reading)
        : cut(value, reading)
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

function copiedObject(value: object, reading: Reading) {
    if (value instanceof Error) {
        return copiedError(value, reading)
    } else if (Array.isArray(value) || value instanceof Set) {
        return copiedList([...value], reading)
    } else if (value instanceof Date) {
        return Number.isNaN(value.getTime())
            ? "Invalid Date"
            : value.toISOString()
    } else if (value instanceof URL) {
        return cut(value.href, reading)
    } else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
        return `[${value.byteLength} bytes]`
    } else if (value instanceof Request) {
        return { method: value.method, url: cut(value.url, reading) }
    } else if (value instanceof Response) {
        return { status: value.status, url: cut(value.url, reading) }
    } else if ("toJSON" in value && typeof value.toJSON === "function") {
        return copied(value.toJSON(), reading)
    } else if (value instanceof URLSearchParams) {
        return copiedFields([...value], reading, isSecretParameter)
    } else if (
        value instanceof Map ||
        value instanceof Headers ||
        value instanceof FormData
    ) {
        return copiedFields(
            [...value].map(([name, held]) => [String(name), held]),
            reading
        )
    } else {
        return copiedFields(Object.entries(value), reading)
    }
}

function copiedList(items: unknown[], reading: Reading) {
    const { items: most } = reading.limits
    const [first, second] = items
    if (
        items.length === 2 &&
        typeof first === "string" &&
        typeof second === "string" &&
        isSecretName(first)
    ) {
        // A name and its value, as `Object.entries` lists a header
        return [first, SECRET]
    }
    const kept: unknown[] = []
    for (const item of items.slice(0, most)) {
        // Past what's read, the rest are only counted
        if (reading.left.characters > 0) {
            kept.push(copied(item, reading))
        }
    }
    return kept.length < items.length
        ? [...kept, `… (${items.length} in all)`]
        : kept
}

// An object's fields, each by its name first: a secret's goes whatever it
// holds, and a count of them, like `tokens: 512`, stays. What's around a
// field can say it holds one too: OAuth's own beside its `code`, a field
// that names a password beside its `value`, and a subject about a login's
// code beside the email's text
function copiedFields(
    fields: [string, unknown][],
    reading: Reading,
    isSecret = isSecretName
) {
    const { items: most } = reading.limits
    const oauth = isOAuth(fields.map(([name]) => name))
    const names = fields.flatMap(([name, held]) =>
        isNaming(name) && typeof held === "string" ? [held.slice(0, 80)] : []
    )
    const about_a_code = fields.some(
        ([name, held]) =>
            /^(?:subject|title)$/i.test(name) &&
            typeof held === "string" &&
            isAboutACode(held.slice(0, 300))
    )
    const said = fields.filter(([, held]) => held !== undefined)
    const kept: [string, unknown][] = []
    for (const [name, held] of said.slice(0, most)) {
        if (reading.left.characters > 0) {
            const secret =
                holdsSecret(name, held, isSecret) ||
                (oauth && isOAuthName(name)) ||
                (isNamed(name) &&
                    names.some((named) => isSecretBeside(named, String(held))))
            const value = secret ? SECRET : copied(held, reading)
            kept.push([
                copiedName(name, reading),
                about_a_code && typeof value === "string"
                    ? withoutSixDigits(value)
                    : value
            ])
        }
    }
    if (kept.length < said.length) {
        kept.push([UNREAD, `${said.length} fields in all`])
    }
    return Object.fromEntries(kept)
}

// A field's name, which someone can write as they can its value, but for
// one that's plainly the code's
function copiedName(name: string, reading: Reading) {
    return /^[a-z][a-z_.]{0,39}$/i.test(name) ? name : cut(name, reading, 100)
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
        return (
            isSecret(name) ||
            ((typeof held === "string" || typeof held === "number") &&
                isLoginCode(name, String(held)))
        )
    }
}

// An error by what helps: its name, what it says, where it was thrown, what
// it carries, like a service's status, and what caused it. A failed query
// is Postgres's own words, its statement and the values it was sent
function copiedError(error: Error, reading: Reading): unknown {
    if (isFailedQuery(error)) {
        const secret = mayHoldSecrets(error.query)
        const said = error.cause
        return {
            name: error.name,
            message: cut(saidByPostgres(error), reading),
            ...(said instanceof Error
                ? copiedFields(
                      Object.entries(postgresFields(said, secret)),
                      reading
                  )
                : {}),
            query: error.query.slice(0, reading.limits.text),
            params: secret ? SECRET : copied(error.params, reading),
            stack: stackOf(error)
        }
    }
    const carried = isPostgresError(error)
        ? postgresFields(error, false)
        : { ...error }
    return {
        ...copiedFields(Object.entries(carried), reading),
        name: error.name,
        message: cut(String(error.message), reading),
        stack: stackOf(error),
        ...(error.cause === undefined
            ? {}
            : { cause: copied(error.cause, reading) })
    }
}
