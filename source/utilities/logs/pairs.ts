import {
    isEverydayName,
    isExplaining,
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
    const objects = objectsOf(text, pairs)
    const oauth = isOAuth(pairs.map(({ name }) => name))
    let kept = ""
    let from = 0
    // What the last field said the one after it is
    let named = ""
    for (const [place, pair] of pairs.entries()) {
        const { index, name, start } = pair
        const { explained = false, names = "" } = objects[place] ?? {}
        if (index < from) {
            // Inside one that's gone already
        } else if (
            (isNamed(name) &&
                [named, names].some((each) =>
                    isSecretBeside(each, startOfValue(text, pair))
                )) ||
            (oauth && isOAuthName(name) && !isNumber(text, pair)) ||
            holdsSecret(text, pair, explained)
        ) {
            const end = endOfValue(text, pair)
            kept += `${text.slice(from, start)}${end > start ? SECRET : ""}`
            from = end
            named = ""
        } else if (isNaming(name) && pair.quote !== undefined) {
            named = startOfValue(text, pair).slice(0, 80)
        }
    }
    return kept + text.slice(from)
}

// What an object's fields say of each other, whichever comes first, as
// ./beside.ts has it of one that's read
type Beside = {
    /** Whether one of them explains the `code` beside it */
    explained: boolean
    /** The secret that one of them names, if one does */
    names: string
}

// The object each pair is in, told by the braces between one and the next
function objectsOf(text: string, pairs: readonly Pair[]) {
    let object: Beside = { explained: false, names: "" }
    let after = 0
    return pairs.map((pair) => {
        if (/[{}]/.test(text.slice(after, pair.index))) {
            object = { explained: false, names: "" }
        }
        after = pair.start
        object.explained ||= isExplaining(pair.name)
        if (isNaming(pair.name) && pair.quote !== undefined) {
            const named = startOfValue(text, pair).slice(0, 80)
            const surer = object.names === "" || isEverydayName(object.names)
            object.names = surer && isSecretName(named) ? named : object.names
        }
        return object
    })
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

function isNumber(text: string, pair: Pair) {
    return pair.quote === undefined && !isList(text, pair)
}

function holdsSecret(text: string, pair: Pair, explained: boolean) {
    const { name, start } = pair
    if (isNumber(text, pair)) {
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
            isLoginCode(name, startOfValue(text, pair), explained)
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
