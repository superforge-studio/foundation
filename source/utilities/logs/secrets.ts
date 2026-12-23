import { APP_SECRET_SHAPES } from "./app.ts"
import {
    isSecretBeside,
    isSecretName,
    isSecretParameter,
    isSecretsName,
    SECRET
} from "./names.ts"
import {
    isAboutACode,
    isLoginCode,
    withoutCards,
    withoutIbans,
    withoutSaidCodes,
    withoutSixDigits
} from "./numbers.ts"
import { withoutSecretPairs } from "./pairs.ts"
import { endOf, hidden, upTo, wordAt } from "./parts.ts"

// What the server's logs and traces never hold: whatever lets someone in or
// moves money. Passwords, hashes, session cookies, API keys and tokens,
// OAuth's `code` and `state`, login links and codes, signed links'
// signatures, webhook secrets, authorization headers, card and bank
// numbers. People's details aren't on this list, and stay
// (workbench/writing-code.md, "Logging and tracing").
//
// It's the net under the code, not a reason to log a secret: what's found
// by its name (./names.ts) or its shape is hidden, and one with neither
// can't be. This app's own go in ./app.ts. Node runs this file from source,
// for source/tracing.ts, so it imports nothing by `@/`.
//
// Anyone can send what's read here, on the server's one thread, so every
// pattern takes time by the text's length and no more: whatever repeats
// inside a lookbehind, or before something that may not come, has a bound
// (`\s{0,8}`, never `\s*`). tests/speed.test.ts holds them to it.

/** `text` with every secret in it replaced, and everything else as it is. */
export function scrubText(text: string) {
    return scrubbed(text, DECODED_AT_MOST)
}

// How many times over a text can be percent-encoded and still be read, like
// an address inside an address inside another
const DECODED_AT_MOST = 3

function scrubbed(text: string, decodings: number): string {
    return [
        withoutSecretParameters,
        withoutSecretPairs,
        withoutNamed,
        withoutSendingAddresses,
        withoutShapes,
        withoutAccounts,
        withoutLoginCodes
    ].reduce((kept, without) => without(kept), withoutEncoded(text, decodings))
}

// What's between two spaces, quotes or parameters, where an address or a
// posted form can be encoded
const RUN = /[^\s"<>&=?#\\]+/g

// A secret written in an address's encoding, like a card typed into a form
// (`4242+4242+…`) or a link inside another (`%2Flogin%23…`), is found in
// what it says decoded, and what's left is encoded again. Text that holds
// none stays as it was
function withoutEncoded(text: string, decodings: number) {
    return decodings === 0
        ? text
        : text.replace(RUN, (run) => {
              // One too short for a secret, or with nothing encoded in it
              if (run.length < 6 || !/[+%]/.test(run)) {
                  return run
              }
              const said = decoded(run)
              const kept = said === run ? run : scrubbed(said, decodings - 1)
              return kept === said ? run : encoded(kept)
          })
}

function decoded(run: string) {
    return run
        .replaceAll("+", " ")
        .replace(/(?:%[0-9a-f]{2})+/gi, (characters) => {
            try {
                return decodeURIComponent(characters)
            } catch {
                // Not UTF-8, as a whole: the plain characters among it
                return characters.replace(/%[0-9a-f]{2}/gi, (character) =>
                    /^%[0-7]/.test(character)
                        ? decodeURIComponent(character)
                        : "\ufffd"
                )
            }
        })
}

function encoded(text: string) {
    return text
        .split(SECRET)
        .map((part) =>
            // Half of an emoji, which can't be encoded, is said to be missing
            encodeURIComponent(
                part.replace(/\p{Surrogate}/gu, "\ufffd")
            ).replaceAll("%20", "+")
        )
        .join(SECRET)
}

// A parameter in an address, or a field of a posted form, whose name can be
// encoded too, as `user%5Btoken%5D` is (./names.ts)
const PARAMETER = /(^|[?&#;\s"'(])([\w.%[\]-]+)=([^&\s"<>#\\]+)/g

function withoutSecretParameters(text: string) {
    return text.replace(
        PARAMETER,
        (whole, before: string, name: string, value: string) =>
            isSecretParameter(name) ||
            // Several, but for a count of them
            (isSecretsName(name) && !/^\d+$/.test(value)) ||
            isLoginCode(name, value)
                ? `${before}${name}=${SECRET}`
                : whole
    )
}

// A name and its value in a sentence, a header or a list of settings:
// `password: hunter2`, `X-Hook-Signature = …`, but not `Signature: Ada`
const NAMED =
    /(?<![\w%[\]-])([\w%[\]-]{2,200})\s{0,20}[:=](?:\s|\\[nrt]){0,20}(?=[^\s"'<>&,;[{][^\s"'<>&,;]{2})/g

// An element of XML, to its value, and a field of a form sent in parts
const XML_TAG = /<([\w:.-]{1,80})(?:\s[^<>]{0,300})?>(?=[^<])/g
const FORM_PART =
    /\bname="([^"\r\n]{1,80})"[^\r\n]{0,300}(?:\r?\n[^\r\n]{1,300}){0,4}\r?\n\r?\n/gi

function withoutNamed(text: string) {
    const said = hidden(text, NAMED, (found) => {
        const name = found[1] ?? ""
        if (!isSecretName(name)) {
            // Before its value is gone through, which many can share
            return undefined
        }
        const [start, end] = wordAt(text, endOf(found))
        return isSecretBeside(name, text.slice(start, end))
            ? [start, end]
            : undefined
    })
    const tagged = hidden(said, XML_TAG, (found) =>
        isSecretName(found[1] ?? "") ? upTo(said, "<", endOf(found)) : undefined
    )
    return hidden(tagged, FORM_PART, (found) =>
        isSecretName(found[1] ?? "")
            ? upTo(tagged, "\n--", endOf(found))
            : undefined
    )
}

// An address up to its path, and whether it's one that takes messages from
// whoever has the whole of it: where a browser takes its notifications, or
// a Slack channel its posts
const ADDRESS = /https:\/\/([\w.-]{1,253}\/(?:fcm\/send\/)?)/gi
const SENDING =
    /^fcm\.googleapis\.com\/|(?:^|\.)push\.[\w.-]{1,253}\/|\.notify\.windows\.com\/|\/fcm\/send\/|^hooks\.slack(?:-gov)?\.com\//i

function withoutSendingAddresses(text: string) {
    return hidden(text, ADDRESS, (found) =>
        SENDING.test(found[1] ?? "") ? wordAt(text, endOf(found)) : undefined
    )
}

// Keys that say what they are: this app's API tokens and Infra's, then
// webhook secrets, Stripe's, OpenAI's and Anthropic's, Google's, GitHub's,
// GitLab's, Slack's, AWS's, Resend's and SendGrid's
const KEYS = [
    /api_[0-9A-Za-z]{20,}/,
    /sf_(?:secret|test)_\w+/,
    /whsec_[\w+/=]+/,
    /[rsp]k_(?:live|test)_\w+/,
    /sk-[\w-]{16,}/,
    /AIza[\w-]{30,}/,
    /GOCSPX-[\w-]{16,}/,
    /ya29\.[\w-]{16,}/,
    /4\/0A[\w-]{16,}/,
    /gh[pousr]_\w{20,}/,
    /github_pat_\w{20,}/,
    /glpat-[\w-]{16,}/,
    /xox[a-z]-[\w-]{10,}/,
    /AKIA[0-9A-Z]{16}/,
    /re_\w{8}_\w{16,}/,
    /SG\.[\w-]{16,}\.[\w-]{16,}/
]

// Secrets told by how they look, wherever they're written. What a match
// keeps, like the name before a value, is looked behind for.
const SHAPES: readonly RegExp[] = [
    // A private key, whole, or cut off before its end
    /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
    // A header, to the end of its line
    /(?<=\b(?:(?:proxy-)?authorization|(?:set-)?cookie)\\{0,8}["']?\s{0,8}[:=]\s{0,8}\\{0,8}["']?)[^\s"'\\][^\r\n"'\\]*/gi,
    /(?<=\bbearer\s{1,8})(?:[\w.~+/=-]{8,}|(?=[a-z]{0,8}\d)[\w.~+/=-]{4,})/gi,
    /(?<=\bbasic\s{1,8})(?=[a-z0-9+/]{0,500}[\d=])[a-z0-9+/]{8,}={0,2}/gi,
    // The password in an address, and in a database's, where an @ or a / can
    // be part of it
    /(?<=\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?|smtps?):\/\/[^\s:/@]{0,100}:)[^\s"'<>]{1,500}(?=@)/gi,
    /(?<=\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@]{0,100}:)[^\s/@]{1,500}(?=@)/gi,
    // A login link's token, which is what follows its `#`
    /(?<=(?:\/|\\u002f)login\b[^\s"'<>#]{0,300}(?:#|%23))[^\s"'<>#&\\)]+/gi,
    // What a name of two words, or a sentence, says is one
    /(?<=\b(?:api|access|private|secret|signing|encryption|webhook) key\s{0,20}[:=]\s{0,20})[^\s"'&,;]{4,}/gi,
    /(?<=\b(?:password|passphrase|passcode|pin(?: code| number)?) is:?\s{1,4})(?=[^\s\d]{0,40}\d)[^\s"'&,;]{3,}/gi,
    /(?<=\b(?:cvv2?|cvc2?|csc|security code)\W{1,3}(?:is )?)\d{3,4}(?!\w)/gi,
    /(?<=\b(?:account|acct|routing)\.?(?: number| num\.?| no\.?)\W{1,3}(?:is |was )?)\d[\d -]{4,16}\d/gi,
    /(?<=\b(?:account|acct|routing)\.?\s{0,2}[:#=]\s{0,2})\d[\d -]{6,16}\d/gi,
    new RegExp(
        `(?<=^|\\W|\\\\[nrtbf])(?:${KEYS.map(({ source }) => source).join("|")})`,
        "g"
    ),
    // A JWT: a header, claims and a signature
    /(?<=^|[^\w-]|\\[nrtbf])eyJ[\w-]+\.[\w-]+\.[\w-]*/g,
    // A SHA-256, as a token's hash is kept
    /(?<=^|[^\w-]|\\[nrtbf])[0-9a-f]{64}(?![\w-])/gi,
    // A Twilio account's ID, which makes a recording's address, open to
    // whoever has it, out of the recording's own ID, which stays
    /(?<=^|[^A-Za-z0-9]|\\[nrtbf])AC[0-9a-f]{32}(?![0-9a-f])/g,
    // Base64 with its padding, as long as a key's
    /(?<![\w+/])[\w+/]{40,}={1,2}(?![\w=])/g,
    ...APP_SECRET_SHAPES.map(
        (shape) => new RegExp(shape.source, `${shape.flags.replace("g", "")}g`)
    )
]

// An ID that says which one something is, and opens nothing by itself: the
// one the database gives a record, on its own or after its kind, and the
// ones other services give a text, a call or a recording (Twilio's), and an
// event (Stripe's and Zernio's, and Standard Webhooks' for each delivery). A
// workflow's run is named for one (backend/workflows/queue.ts). An ID that
// does open something, like a booking's that cancels it, is never here
const PLAIN_ID =
    /(?<![0-9a-fA-F])[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}(?![0-9a-fA-F])|(?<![A-Za-z0-9])(?:(?:SM|MM|CA|RE)[0-9a-f]{32}|(?:evt|msg)_[A-Za-z0-9]{8,32})(?![A-Za-z0-9])/g

// A long run with no spaces, as a token is, but not an email's Message-ID,
// which has an @ after it
const RANDOM_RUN = /(?<![\w-])[\w-]{40,}(?![\w-]|@)/g

function withoutShapes(text: string) {
    return SHAPES.reduce(
        (kept, shape) => kept.replace(shape, SECRET),
        text
    ).replace(RANDOM_RUN, (run) => (holdsToken(run) ? SECRET : run))
}

// Whether a long run has a token in it, besides the IDs: a record's ID, or
// a workflow's run's, which is named for one, is how it's followed from line
// to line. Beside an ID, a shorter one counts too
function holdsToken(run: string) {
    const besides = run.split(PLAIN_ID)
    const joined = besides.join("")
    return (
        (joined.length >= 40 && looksRandom(joined)) ||
        (besides.length > 1 && besides.some(isShortToken))
    )
}

// The words, the numbers and the dates that a run, or a file, is named
// with, like `KitchenQuote2024`, `DSC04021` or `20261222T143055Z`
const WORDS =
    /(?<![A-Za-z0-9])(?:(?:[A-Za-z][a-z]{2,}(?:[A-Z][a-z]{2,}){0,8}|[A-Z]{3,})\d{0,5}|\d+(?:T\d+Z?)?)(?![A-Za-z0-9])|[_-]/g

// Whether what's beside an ID is a token: what's left without its words is
// as long as the shortest there is, and has a digit or looks drawn at random
function isShortToken(part: string) {
    const left = part.replace(WORDS, "")
    return left.length >= 17 && (/\d/.test(left) || looksRandom(left))
}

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

// Cards and bank accounts, but for in an ID, whose digits are one's now and
// then
function withoutAccounts(text: string) {
    let kept = ""
    let from = 0
    for (const { 0: id, index } of text.matchAll(PLAIN_ID)) {
        kept += `${withoutIbans(withoutCards(text.slice(from, index)))}${id}`
        from = index + id.length
    }
    return kept + withoutIbans(withoutCards(text.slice(from)))
}

function withoutLoginCodes(text: string) {
    const kept = withoutSaidCodes(text)
    return isAboutACode(text) ? withoutSixDigits(kept) : kept
}
