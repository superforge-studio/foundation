import {
    APP_SECRET_NAMES,
    APP_SECRET_PARAMETERS,
    APP_SECRET_SHAPES
} from "./app.ts"

// What the server's logs and traces never hold: whatever lets someone in or
// moves money. Passwords, hashes, session cookies, API keys and tokens,
// OAuth's `code` and `state`, login links and codes, signed links'
// signatures, webhook secrets, authorization headers, card and bank
// numbers. People's details aren't on this list, and stay
// (workbench/writing-code.md, "Logging and tracing").
//
// It's the net under the code, not a reason to log a secret: what's found
// by its name or its shape is hidden, and one with neither can't be. This
// app's own go in ./app.ts. Node runs this file from source, for
// source/tracing.ts, so it imports nothing by `@/`.

/** What a secret is replaced with. */
export const SECRET = "[secret]"

// A name with its case, hyphens and underscores gone, so `X-Api-Key`,
// `api_key` and `apiKey` are one
function normalized(name: string) {
    return name.toLowerCase().replace(/[^a-z0-9]/g, "")
}

// The names that are a secret's whole name
const SECRET_NAMES = new Set(
    [
        "auth",
        "authorization",
        "session",
        "pass",
        "passwd",
        "pwd",
        "passphrase",
        "passcode",
        "pin",
        "otp",
        "totp",
        "jwt",
        "assertion",
        "code_verifier",
        "code_challenge",
        "login_code",
        "one_time_code",
        "verification_code",
        // A browser's push subscription, which anyone can send to with
        "p256dh",
        "salt",
        "card_number",
        "cvc",
        "cvv",
        "cvv2",
        "security_code",
        "account_number",
        "routing_number",
        "bank_account",
        "sort_code",
        "iban",
        "aws_access_key_id",
        ...APP_SECRET_NAMES
    ].map(normalized)
)

// How a secret's name ends, whatever's before it: `csrf_token`,
// `X-Amz-Signature`, `token_hash`
const SECRET_ENDINGS = [
    "token",
    "secret",
    "password",
    "apikey",
    "accesskey",
    "secretkey",
    "privatekey",
    "signingkey",
    "encryptionkey",
    "authorization",
    "signature",
    "cookie",
    "credential",
    "credentials",
    "hash"
]

/** Whether what `name` holds is a secret, wherever it's written. */
export function isSecretName(name: string) {
    const plain = normalized(name)
    return (
        SECRET_NAMES.has(plain) ||
        SECRET_ENDINGS.some((ending) => plain.endsWith(ending))
    )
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

/** Whether `value` is a login code under a name like `code`: six digits. */
export function isLoginCode(name: string, value: string) {
    return normalized(name).endsWith("code") && /^\d{3}[ -]?\d{3}$/.test(value)
}

// Secrets told by how they look, wherever they're written. What a match
// keeps, like the name before a value, is looked behind for.
const SHAPES: readonly RegExp[] = [
    // A private key, whole, or cut off before its end
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    // A header, to the end of its line
    /(?<=\b(?:(?:proxy-)?authorization|(?:set-)?cookie)\\*["']?\s*[:=]\s*\\*["']?)[^\s"'\\][^\r\n"'\\]*/gi,
    /(?<=\bbearer\s+)[\w.~+/=-]{8,}/gi,
    /(?<=\bbasic\s+)(?=[a-z0-9+/]*[\d=])[a-z0-9+/]{8,}={0,2}/gi,
    // The password in an address, like a database's
    /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s/@]+(?=@)/gi,
    // A login link's token, which is what follows its `#`
    /(?<=\/login\b[^\s"'<>#]*(?:#|%23))[^\s"'<>#&\\)]+/gi,
    // Where a browser takes its notifications: whoever has it can send one
    /(?<=https:\/\/(?:fcm\.googleapis\.com|(?:[\w-]+\.)*push\.[\w.-]+|[\w.-]+\.notify\.windows\.com)\/)[^\s"'<>]+/gi,
    // A value beside its name in a sentence: `password: hunter2`
    /(?<=(?:password|passwd|passphrase|passcode|secret|token|(?:api|access|private|secret|signing)[ _-]?key)\s*[:=]\s*)[^\s"'&,;]{4,}/gi,
    /(?<=\b(?:account|routing)(?: number| no\.?)\W{1,3}(?:is )?)\d[\d -]{4,16}\d/gi,
    // Keys that say what they are: this app's API tokens and Infra's, then
    // webhook secrets, Stripe's, OpenAI's and Anthropic's, Google's,
    // GitHub's, Slack's, AWS's, Resend's and SendGrid's
    /\bapi_[0-9A-Za-z]{20,}/g,
    /\bsf_(?:secret|test)_\w+/g,
    /\bwhsec_[\w+/=]+/g,
    /\b[rsp]k_(?:live|test)_\w+/g,
    /\bsk-[\w-]{16,}/g,
    /\bAIza[\w-]{30,}/g,
    /\bgh[pousr]_\w{20,}/g,
    /\bgithub_pat_\w{20,}/g,
    /\bxox[a-z]-[\w-]{10,}/g,
    /\bAKIA[0-9A-Z]{16}\b/g,
    /\bre_\w{8}_\w{16,}/g,
    /\bSG\.[\w-]{16,}\.[\w-]{16,}/g,
    // A JWT: a header, claims and a signature
    /\beyJ[\w-]+\.[\w-]+\.[\w-]*/g,
    // A SHA-256, as a token's hash is kept
    /(?<![\w-])[0-9a-f]{64}(?![\w-])/gi,
    // Base64 with its padding, as long as a key's
    /(?<![\w+/])[\w+/]{40,}={1,2}(?![\w=])/g,
    ...APP_SECRET_SHAPES.map(
        (shape) => new RegExp(shape.source, `${shape.flags.replace("g", "")}g`)
    )
]

/** `text` with every secret in it replaced, and everything else as it is. */
export function scrubText(text: string) {
    let scrubbed = withoutSecretPairs(withoutSecretParameters(text))
    for (const shape of SHAPES) {
        scrubbed = scrubbed.replace(shape, SECRET)
    }
    return withoutLoginCodes(
        scrubbed
            .replace(RANDOM_RUN, (run) => (looksRandom(run) ? SECRET : run))
            .replace(CARD, (digits) => (isCard(digits) ? SECRET : digits))
            .replace(IBAN, (value) => (isIban(value) ? SECRET : value))
    )
}

// A parameter in an address, or a field of a posted form
const PARAMETER = /(^|[?&#;\s"'(])([\w.%[\]-]{1,80})=([^&\s"'<>#\\]+)/g

// The same in an address that's encoded inside another's parameter
const ENCODED_PARAMETER =
    /(%3F|%26)([\w.-]{1,80})%3D(?:(?!%26|%23)[^&\s"'<>#])+/gi

function withoutSecretParameters(text: string) {
    return text
        .replace(PARAMETER, (whole, before: string, name: string) =>
            isSecretParameter(name) ? `${before}${name}=${SECRET}` : whole
        )
        .replace(ENCODED_PARAMETER, (whole, before: string, name: string) =>
            isSecretParameter(name) ? `${before}${name}%3D${SECRET}` : whole
        )
}

// A name and the start of its value in JSON, however often it's been
// quoted: `"token":"`, or `\"token\":\"` in a string of it; or as Node
// prints an object, with no quotes around the name: `token: '`
const PAIR =
    /(?:(\\*["'])([\w.-]{1,80})\1\s*:\s*(\\*["'])?|\b([\w-]{1,80})\s*:\s*(["'`]))/g

// JSON written as text, with the values of its secret names replaced: each
// to the quote that closes it, or, for a number, to the next comma. What's
// cut off before its quote goes whole
function withoutSecretPairs(text: string) {
    let kept = ""
    let from = 0
    for (const pair of text.matchAll(PAIR)) {
        const [whole, , quoted, after_quoted, bare, after_bare] = pair
        const name = quoted ?? bare ?? ""
        const quote = after_quoted ?? after_bare
        const start = pair.index + whole.length
        if (pair.index >= from && isSecretName(name)) {
            const end = endOfValue(text, start, quote)
            // An object's or a list's own names say what's secret in it
            if (quote !== undefined || !/[[{]/.test(text[start] ?? "")) {
                kept += `${text.slice(from, start)}${SECRET}`
                from = end
            }
        }
    }
    return kept + text.slice(from)
}

function endOfValue(text: string, start: number, quote: string | undefined) {
    if (quote === undefined) {
        const rest = text.slice(start).search(/[,}\]\s]/)
        return rest === -1 ? text.length : start + rest
    }
    let end = text.indexOf(quote, start)
    // One with more backslashes before it is inside the value
    while (end > start && text[end - 1] === "\\") {
        end = text.indexOf(quote, end + quote.length)
    }
    return end === -1 ? text.length : end
}

// A long run with no spaces, as a token is, but not an email's Message-ID,
// which has an @ after it
const RANDOM_RUN = /(?<![\w-])[\w-]{40,}(?![\w-]|@)/g

// Whether a run of letters, digits, `-` and `_` looks drawn at random, as
// a token is, rather than written, as a file's name is: it has capitals,
// small letters and digits with hardly a separator, or changes between
// them nearly every other character
function looksRandom(run: string) {
    const separators = run.replace(/[^_-]/g, "").length
    const mixed = /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run)
    const changes = [...run].filter(
        (character, index) =>
            index > 0 && kindOf(character) !== kindOf(run[index - 1] ?? "")
    ).length
    return (
        (mixed && separators <= run.length / 8) || changes >= run.length * 0.4
    )
}

function kindOf(character: string) {
    if (/[a-z]/.test(character)) {
        return "small"
    } else if (/[A-Z]/.test(character)) {
        return "capital"
    } else if (/\d/.test(character)) {
        return "digit"
    } else {
        return "separator"
    }
}

// Digits a card's number could be, in groups or not
const CARD = /(?<![\w-])\d(?:[ -]?\d){12,18}(?![\w-])/g

// How a card's number starts: Visa, Mastercard, Amex, Discover, JCB and
// Diners
const CARD_START = /^(?:4|5[1-5]|2[2-7]|3[47]|6(?:011|4[4-9]|5)|35|3(?:0|6|8))/

/** Whether `value` is a card's number: its start, and its check digit. */
export function isCard(value: string) {
    const digits = value.replace(/\D/g, "")
    if (
        digits.length < 13 ||
        digits.length > 19 ||
        !CARD_START.test(digits) ||
        /^(\d)\1*$/.test(digits)
    ) {
        return false
    }
    const sum = [...digits].reverse().reduce((total, digit, index) => {
        const doubled = Number(digit) * (index % 2 === 1 ? 2 : 1)
        return total + (doubled > 9 ? doubled - 9 : doubled)
    }, 0)
    return sum % 10 === 0
}

// A bank account's international number, in groups or not
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g

// Whether it's one, by its check digits: the number they make, with the
// letters counted from 10, leaves 1 when it's divided by 97
function isIban(value: string) {
    const plain = value.replaceAll(" ", "")
    const moved = `${plain.slice(4)}${plain.slice(0, 4)}`
    const digits = moved.replace(/[A-Z]/g, (letter) =>
        String(letter.charCodeAt(0) - 55)
    )
    const left = [...digits].reduce(
        (total, digit) => (total * 10 + Number(digit)) % 97,
        0
    )
    return left === 1
}

// Words a login code comes with, in an email or a text
const ABOUT_A_CODE =
    /\b(?:codes?|passcode|otp|log(?:ging)?[ -]?in|sign(?:ing)?[ -]?in|verify|verification|one[ -]time)\b/i

// Six digits on their own, together or in two threes
const SIX_DIGITS = /(?<![\w.#+])\d{3}[ -]?\d{3}(?!\w|[.-]\d)/g

// A login's code can't be told from any other six digits but by what's
// said around it, so all of them go from a text about one
function withoutLoginCodes(text: string) {
    return ABOUT_A_CODE.test(text) ? text.replace(SIX_DIGITS, SECRET) : text
}
