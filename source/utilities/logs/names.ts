import { APP_SECRET_NAMES, APP_SECRET_PARAMETERS } from "./app.ts"

// Secrets told by their name: a field that's logged, a column, a parameter
// in an address, a line of JSON (./secrets.ts has what's hidden, and why).
// This app's own go in ./app.ts. Node runs this file from source, for
// source/tracing.ts, so it imports nothing by `@/`.

/** What a secret is replaced with. */
export const SECRET = "[secret]"

// The longest a name is read: anyone can send one, and no field that means
// something has one near it
const NAME_AT_MOST = 400

// How many times over a name can be percent-encoded and still be read
const DECODED_AT_MOST = 3

// A name with its case, hyphens and underscores gone, so `X-Api-Key`,
// `api_key` and `apiKey` are one, and so are `user[token]` and what an
// address makes of it, `user%5Btoken%5D`
export function normalized(name: string) {
    return decodedName(name)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "")
}

// A name as it was written, without the place in a list an item's has:
// `tokens[]` and `api_keys[0]` are `tokens` and `api_keys`
function decodedName(name: string) {
    return asWritten(name).replace(LIST_ITEM, "")
}

// No list is in more than a few others, and a name can be all brackets
const LIST_ITEM = /(?:\[\d{0,9}\]){1,5}$/

function asWritten(name: string) {
    let said = name.slice(0, NAME_AT_MOST)
    for (
        let times = 0;
        times < DECODED_AT_MOST && said.includes("%");
        times++
    ) {
        said = said.replace(/%([0-9a-f]{2})/gi, (_, code: string) =>
            String.fromCharCode(Number.parseInt(code, 16))
        )
    }
    return said
}

// The names that are a secret's whole name
const SECRET_NAMES = new Set(
    [
        "auth",
        "session",
        "session_id",
        "connect.sid",
        "phpsessid",
        "jsessionid",
        "csrf",
        "xsrf",
        "bearer",
        "pass",
        "pwd",
        "pin",
        "jwt",
        "jws",
        "assertion",
        "code_verifier",
        "code_challenge",
        // A browser's push subscription, which anyone can send to with
        "p256dh",
        "salt",
        "aws_access_key_id",
        ...APP_SECRET_NAMES
    ].map(normalized)
)

// What makes a name a secret's wherever it is in it: `password_confirmation`
const SECRET_PARTS = ["password", "passwd", "passphrase"]

// How a secret's name ends, whatever's before it: `csrf_token`,
// `X-Amz-Signature`, `token_hash`, `bank_account_number`
const SECRET_ENDINGS = [
    "token",
    "token_value",
    "secret",
    "secret_value",
    "api_key",
    "api_key_value",
    "access_key",
    "secret_key",
    "private_key",
    "signing_key",
    "encryption_key",
    "authorization",
    "signature",
    "signature_256",
    "signature_ed25519",
    "hmac",
    "hmac_sha256",
    "cookie",
    "credential",
    "credentials",
    "hash",
    // One-time codes, and links that log someone in
    "otp",
    "otp_code",
    "passcode",
    "login_code",
    "one_time_code",
    "verification_code",
    "security_code",
    "authorization_code",
    "auth_code",
    "access_code",
    "reset_code",
    "mfa_code",
    "2fa_code",
    "sms_code",
    "sign_in_code",
    "verify_code",
    "confirmation_code",
    "device_code",
    "oauth_state",
    "login_link",
    "login_url",
    "magic_link",
    "reset_link",
    "reset_url",
    // Cards and bank accounts
    "card_number",
    "card_no",
    "card_pin",
    "cc_number",
    "cvc",
    "cvc2",
    "cvc_code",
    "cvv",
    "cvv2",
    "cvv_code",
    "account_number",
    "account_no",
    "routing_number",
    "routing_no",
    "bank_account",
    "sort_code",
    "iban",
    "iban_number"
].map(normalized)

// How one ends when it's a word of its own, `smtp_pass` or `smtpPass`, and
// not the end of another, like `bypass`
const LAST_WORD = /[^a-z0-9](?:pass|pwd|pin|jwt)$/i
const LAST_WORD_CAPITALIZED = /[a-z0-9](?:Pass|Pwd|Pin|Jwt)$/

// The last part of a name in parts: `user[pin]`, `user.pin`
const LAST_PART = /[[.]([^[\].]+)\]?$/

/** Whether what `name` holds is a secret, wherever it's written. */
export function isSecretName(name: string): boolean {
    if (name.length > NAME_AT_MOST) {
        // Too long to be read, so what it holds isn't shown
        return true
    }
    const plain = normalized(name)
    return (
        SECRET_NAMES.has(plain) ||
        SECRET_PARTS.some((part) => plain.includes(part)) ||
        SECRET_ENDINGS.some((ending) => plain.endsWith(ending)) ||
        endsAsSecret(decodedName(name)) ||
        (LIST_ITEM.test(asWritten(name)) && isSecretsName(plain))
    )
}

function endsAsSecret(name: string) {
    const [, part] = LAST_PART.exec(name) ?? []
    return (
        LAST_WORD.test(name) ||
        LAST_WORD_CAPITALIZED.test(name) ||
        (part !== undefined && SECRET_NAMES.has(normalized(part)))
    )
}

// The names that are an everyday word too, on their own
const EVERYDAY_WORDS = new Set([
    "session",
    "signature",
    "auth",
    "pass",
    "hash",
    "salt",
    "cookie",
    "bearer",
    "assertion",
    "credential",
    "credentials"
])

/** Whether `name` is an everyday word, as well as a secret's name. */
export function isEverydayName(name: string) {
    return EVERYDAY_WORDS.has(normalized(name))
}

/** Whether `value` starts as someone's words do, not as a secret does. */
export function readsAsWords(value: string) {
    return /\S\s+\S|^\p{L}{1,15}[.!?]?$/u.test(value.slice(0, 200))
}

/**
 * Whether `value` is a secret because someone wrote `name` beside it, as in
 * a sentence or a form's list of answers. A word after an everyday one
 * isn't: `Next session: Tuesday`, `Signature: Ada Lovelace`.
 */
export function isSecretBeside(name: string, value: string) {
    return isSecretName(name) && !(isEverydayName(name) && readsAsWords(value))
}

/**
 * Whether `name` is several secrets', like `cookies` or `tokens`, which a
 * count can go by too: `tokens: 512` says how long an answer was.
 */
export function isSecretsName(name: string) {
    const plain = normalized(name)
    return plain.endsWith("s") && isSecretName(plain.slice(0, -1))
}

// The names that are a secret's only in an address: OAuth's `code` and
// `state`, and a signed link's own. Elsewhere `code` is what an error says
// of itself, and `state` is where someone lives.
const SECRET_PARAMETERS = new Set(
    ["code", "state", "sig", "key", "nonce", "ticket", "proof"]
        .concat(APP_SECRET_PARAMETERS)
        .map(normalized)
)

/** Whether an address's parameter named `name` holds a secret. */
export function isSecretParameter(name: string) {
    return SECRET_PARAMETERS.has(normalized(name)) || isSecretName(name)
}

// What an error, or anything else that's explained, has beside its `code`
const EXPLAINING = new Set(["message", "detail", "title", "type"])

/** Whether `name` is a field that says what the `code` beside it is. */
export function isExplaining(name: string) {
    return EXPLAINING.has(normalized(name))
}

// The fields only OAuth's own requests have beside `code` and `state`
const OAUTH_NAMES = new Set(
    ["grant_type", "redirect_uri", "response_type"].map(normalized)
)

/**
 * Whether these are the fields of one of OAuth's own requests or answers,
 * whose `code` and `state` are secrets outside an address too: one with a
 * field only OAuth has, or with nothing but the two, and what goes with
 * them.
 */
export function isOAuth(names: readonly string[]) {
    const plain = names.map(normalized)
    return (
        plain.some((name) => OAUTH_NAMES.has(name)) ||
        (plain.includes("code") &&
            plain.includes("state") &&
            plain.every((name) =>
                ["code", "state", "scope", "iss"].includes(name)
            ))
    )
}

/** Whether `name` is OAuth's `code` or `state`. */
export function isOAuthName(name: string) {
    return ["code", "state"].includes(normalized(name))
}

// The two fields of a list that says each of its fields by name and value,
// as a form's answers come: `{ "name": "password", "value": "…" }`
const NAMING = new Set(["name", "key", "field", "label", "header", "id"])
const NAMED = new Set(["value", "values", "answer", "content"])

/** Whether `name` is a field that holds another's name. */
export function isNaming(name: string) {
    return NAMING.has(normalized(name))
}

/** Whether `name` is a field that holds what the one beside it names. */
export function isNamed(name: string) {
    return NAMED.has(normalized(name))
}
