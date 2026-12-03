import { z } from "zod"
import { page_path } from "./events"

// What the toolbar (frontend/components/toolbar/) posts to the app's own
// /api/comments (backend/comments/), which checks it with the same schemas
// before it sends it on to Superforge Infra with who filed it, as Infra
// checks it (backend/infra/README.md, "Comments").

/** The most a comment says, in characters, as Infra takes it. */
export const LONGEST_COMMENT = 5000

/** How big one comment's body can be, in bytes, as Infra takes it. */
export const COMMENT_BODY_LIMIT = 32 * 1024

/** The longest page's query a comment keeps, in characters, as Infra takes it. */
export const LONGEST_QUERY = 2048

// Words in a parameter's name that say it carries a credential, as in
// `token`, `access_token`, `apiKey`, `oobCode`, `session_id` or
// `X-Amz-Signature`
const CREDENTIAL_WORDS = new Set([
    "auth",
    "authorization",
    "code",
    "credential",
    "credentials",
    "jwt",
    "key",
    "nonce",
    "otp",
    "passcode",
    "password",
    "pin",
    "pwd",
    "secret",
    "session",
    "sig",
    "signature",
    "ticket",
    "token"
])

// Names that carry one alone: Skylevel's links sent to one person,
// `?c=<their contact method>`
const CREDENTIAL_NAMES = new Set(["c"])

/**
 * A page's query as a comment keeps it, from `location.search`, so whoever
 * reads the comment can open the same record (`?contact=…`): every
 * parameter, as the address has it and in its order, but those that carry
 * a credential, by their name (a word of it among `CREDENTIAL_WORDS`, or
 * one of `CREDENTIAL_NAMES`) or a value shaped like one (`tokenShaped`).
 * Null when nothing's left, or when what's left is longer than Infra takes
 * or isn't an address's query, which the comment then goes without.
 */
export function pageQuery(search: string): string | null {
    const kept = search
        .replace(/^\?/, "")
        .split("&")
        .filter((pair) => pair !== "" && !carriesCredential(pair))
    const query = `?${kept.join("&")}`
    if (kept.length === 0 || query.length > LONGEST_QUERY) {
        return null
    } else if (!/^\?[\x21\x22\x24-\x7e]+$/.test(query)) {
        // Not as an address says it: a fragment, a space or a character
        // the browser would have escaped
        return null
    } else {
        return query
    }
}

// Whether a parameter, `name=value` as the address has it, carries a
// credential, by its name or its value
function carriesCredential(pair: string) {
    const [raw_name = "", ...raw_value] = pair.split("=")
    const name = unescaped(raw_name)
    const words = name
        .split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/)
        .map((word) => word.toLowerCase())
    return (
        CREDENTIAL_NAMES.has(name.toLowerCase()) ||
        words.some((word) => CREDENTIAL_WORDS.has(word)) ||
        tokenShaped(unescaped(raw_value.join("=")))
    )
}

/**
 * Whether a value is shaped like a credential: a JWT, three base64url
 * parts, or 32 letters, digits, `-` and `_` or more, with capitals,
 * lowercase letters and digits among them, as a random token has (an API
 * token, a session's), where an ID, like a UUID, keeps to one case.
 */
export function tokenShaped(value: string) {
    return (
        /^eyJ[\w-]*\.[\w-]*\.[\w-]*$/.test(value) ||
        (/^[\w-]{32,}$/.test(value) &&
            /[A-Z]/.test(value) &&
            /[a-z]/.test(value) &&
            /\d/.test(value))
    )
}

// A name or a value as it reads, with `+` a space and its escapes undone,
// or as it is when an escape is broken
function unescaped(text: string) {
    try {
        return decodeURIComponent(text.replaceAll("+", " "))
    } catch {
        return text
    }
}

/**
 * A comment's page's query: what the toolbar sends, `pageQuery`'s, which
 * the server takes through `pageQuery` again, so a parameter that carries
 * a credential never reaches Infra whatever a page sent. Null, or left
 * out, for a page with none, and never a reason to refuse a comment: a
 * query it can't keep is dropped, and the comment keeps its path.
 */
export const page_query = z
    .string()
    .max(4 * LONGEST_QUERY)
    .nullish()
    .transform((search) =>
        search === null || search === undefined ? null : pageQuery(search)
    )

/** What someone wrote: something, and at most `LONGEST_COMMENT` characters. */
export const comment_body = z
    .string()
    .trim()
    .min(1, "Write what should change first")
    .max(LONGEST_COMMENT, "That's more than a comment can say")

// A place or a length on the page, in whole CSS pixels: a page can be
// scrolled far, and an element can sit above its top
const coordinate = z.number().int().min(-1_000_000).max(10_000_000)
const length = z.number().int().min(0).max(10_000_000)

/**
 * The element a comment is about, as the toolbar describes it
 * (components/toolbar/describe.ts): a CSS selector from the page's body,
 * which finds it again; its tag; the text it shows or its label, null when
 * it may show something private; its `class`, which an agent can search
 * the code for; and its box on the page, from the top of the document.
 */
export const commented_element = z.object({
    selector: z.string().trim().min(1).max(1000),
    tag: z
        .string()
        .max(64)
        .regex(/^[a-z][a-z0-9-]*$/),
    text: z.string().max(1000).nullable(),
    classes: z.string().max(1000).nullable(),
    box: z.object({
        x: coordinate,
        y: coordinate,
        width: length,
        height: length
    })
})
export type CommentedElement = z.infer<typeof commented_element>

/**
 * A comment as the toolbar posts it: what was written, the page it's on,
 * its query, which says which record was open, the element, or null for
 * the page as a whole, and the window's size. Nothing of who wrote it,
 * which the server adds from their session.
 */
export const page_comment = z.object({
    body: comment_body,
    path: page_path,
    query: page_query,
    title: z.string().trim().max(200).nullable(),
    element: commented_element.nullable(),
    viewport: z.object({ width: length, height: length }).nullable()
})
export type PageComment = z.input<typeof page_comment>
