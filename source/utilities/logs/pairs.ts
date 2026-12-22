import {
    isNamed,
    isNaming,
    isOAuth,
    isOAuthName,
    isSecretBeside,
    isSecretName,
    isSecretsName,
    SECRET
} from "./names.ts"
import { isLoginCode } from "./numbers.ts"
import { endOf } from "./parts.ts"

// The secrets in JSON that's part of a text, like a service's answer in an
// error's message, by the name beside each (./secrets.ts). JSON on its own
// is read as what it says instead (./plain.ts). Node runs this file from
// source, for source/tracing.ts, so it imports nothing by `@/`.

// A name and the start of its value in JSON, however often it's been
// quoted: `"token":"`, or `\"token\":\"` in a string of it; or as Node
// prints an object, with no quotes around the name: `token: '`
const PAIR =
    /(?:(\\{0,31}["'])([\w .%[\]-]{1,200})\1\s{0,8}:\s{0,8}(\\{0,31}["'])?|(?<![\w-])([\w-]{1,80})\s{0,8}:\s{0,8}(["'`]|(?=[[{])))/g

/**
 * JSON written as text, with the values of its secret names replaced: each
 * to the quote that closes it, a list or an object whole, and a number to
 * the next comma. What's cut off before its end goes to the text's end.
 */
export function withoutSecretPairs(text: string) {
    const pairs = [...text.matchAll(PAIR)].map(pairFrom)
    const oauth = isOAuth(pairs.map(({ name }) => name))
    let kept = ""
    let from = 0
    // What the last field said the one after it is
    let named = ""
    for (const pair of pairs) {
        const { index, name, start } = pair
        if (index < from) {
            // Inside one that's gone already
        } else if (
            (isNamed(name) &&
                isSecretBeside(named, startOfValue(text, pair))) ||
            (oauth && isOAuthName(name)) ||
            holdsSecret(text, pair)
        ) {
            const end = endOfValue(text, pair)
            kept += `${text.slice(from, start)}${end > start ? SECRET : ""}`
            from = end
            named = ""
        } else if (isNaming(name) && pair.quote !== undefined) {
            named = text.slice(start, start + 80).split(pair.quote)[0] ?? ""
        }
    }
    return kept + text.slice(from)
}

type Pair = {
    index: number
    name: string
    /** The quote its value is in, if it's a text */
    quote: string | undefined
    /** The one around the texts in its value, if it's a list or an object */
    inside: string
    /** Where its value starts, inside its quote */
    start: number
}

function pairFrom(found: RegExpExecArray): Pair {
    const [, name_quote, quoted, quote, bare, bare_quote] = found
    return {
        index: found.index,
        name: quoted ?? bare ?? "",
        quote: (quote ?? bare_quote) || undefined,
        inside: name_quote ?? "'",
        start: endOf(found)
    }
}

function isList(text: string, { quote, start }: Pair) {
    return quote === undefined && /[[{]/.test(text[start] ?? "")
}

function holdsSecret(text: string, pair: Pair) {
    const { name, quote, start } = pair
    if (quote === undefined && !isList(text, pair)) {
        // A number, unless it's a count of them, or whether there's one
        return (
            isSecretName(name) &&
            !/^(?:null|true|false|undefined)?(?!\w)/.test(
                text.slice(start, start + 10)
            )
        )
    } else {
        return (
            isSecretName(name) ||
            isSecretsName(name) ||
            isLoginCode(name, startOfValue(text, pair))
        )
    }
}

// The start of a value, which is as much as says what it is. Its end isn't
// looked for past that: a list can be as long as the text, with as many
// more inside it
function startOfValue(text: string, pair: Pair) {
    const start = text.slice(0, pair.start + 200)
    return start.slice(pair.start, endOfValue(start, pair))
}

function endOfValue(text: string, pair: Pair) {
    const { quote, start } = pair
    if (isList(text, pair)) {
        return endOfList(text, pair)
    } else if (quote === undefined) {
        const end = /[,}\]\s]/g
        end.lastIndex = start
        return end.exec(text)?.index ?? text.length
    }
    let end = text.indexOf(quote, start)
    // One with more backslashes before it is inside the value
    while (end > start && text[end - 1] === "\\") {
        end = text.indexOf(quote, end + quote.length)
    }
    return end === -1 ? text.length : end
}

// Where a list or an object closes, leaving out the brackets in its texts
function endOfList(text: string, { start, inside }: Pair) {
    const parts = /\\{0,31}["']|[[\]{}]/g
    parts.lastIndex = start
    let depth = 0
    let in_text = false
    for (let part = parts.exec(text); part !== null; part = parts.exec(text)) {
        if (part[0] === inside) {
            in_text = !in_text
        } else if (!in_text && /[[{]/.test(part[0])) {
            depth += 1
        } else if (!in_text && /[\]}]/.test(part[0])) {
            depth -= 1
            if (depth === 0) {
                return parts.lastIndex
            }
        }
    }
    return text.length
}
