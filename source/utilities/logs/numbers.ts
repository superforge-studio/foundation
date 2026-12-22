import { normalized, SECRET } from "./names.ts"
import { hidden } from "./parts.ts"

// Secrets told by their digits: cards, bank accounts and login codes, in
// whatever someone wrote (./secrets.ts). Each walks no further than its
// number could go from where one could start, so a long text costs its
// length. Node runs this file from source, for source/tracing.ts, so it
// imports nothing by `@/`.

// Where a number can start: at a word's start, or after a line's end that's
// written `\n`, as in JSON
const CARD_START = /(?<=^|\W|\\[nrtbf])(?<!\d\.)\d/g
const IBAN_START = /(?<=^|\W|\\[nrtbf])[a-z]{2}\d{2}/gi

// How each brand's numbers start, and how long they are: Visa, Mastercard,
// Amex, Diners, Discover, JCB and UnionPay
const CARD =
    /^(?:4\d{15}(?:\d{3})?|(?:5[1-5]|2[2-7])\d{14}|3[47]\d{13}|3(?:0|6|8|9)\d{12}|6(?:011|4[4-9]\d|5\d\d)\d{12}(?:\d{3})?|35\d{14}|62\d{14}(?:\d{3})?)$/

/** Whether `digits` are a card's number: its start, length and check digit. */
export function isCard(digits: string) {
    if (!CARD.test(digits) || /^(\d)\1*$/.test(digits)) {
        return false
    }
    const sum = [...digits].reverse().reduce((total, digit, index) => {
        const doubled = Number(digit) * (index % 2 === 1 ? 2 : 1)
        return total + (doubled > 9 ? doubled - 9 : doubled)
    }, 0)
    return sum % 10 === 0
}

/** `text` with every card's number in it hidden, however it's spaced. */
export function withoutCards(text: string) {
    return hidden(text, CARD_START, ({ index }) => {
        const end = cardEnd(text, index)
        return end === undefined ? undefined : [index, end]
    })
}

// Where the card that starts at `start` ends, if one does: groups of digits
// with the same thing between them, or of four or more, so an expiry beside
// a card isn't part of it, nor two phone numbers a card
function cardEnd(text: string, start: number) {
    const group = /(\d+)(\s{1,3}|[-.–—])?/y
    group.lastIndex = start
    let digits = ""
    let between: string | undefined
    let mixed = false
    let short = false
    while (digits.length < 19) {
        const found = group.exec(text)
        if (found === null) {
            return undefined
        }
        const [, grouped = "", after] = found
        const end = found.index + grouped.length
        digits += grouped
        if (isCard(digits) && !/\w/.test(text[end] ?? "")) {
            return end
        }
        const separator = after?.trim()
        mixed ||= between !== undefined && between !== separator
        short ||= grouped.length < 4
        // A dot after a few digits is a price's, or any number's decimals
        if (
            separator === undefined ||
            (short && (mixed || separator === "."))
        ) {
            return undefined
        }
        between = separator
    }
    return undefined
}

// How long each country's bank account numbers are (IBAN's registry)
const IBAN_LENGTHS = new Map(
    "AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BI27 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DJ27 DK18 DO28 EE20 EG29 ES24 FI18 FK18 FO18 FR27 GB22 GE22 GI23 GL18 GR27 GT28 HN28 HR21 HU28 IE22 IL23 IQ23 IS26 IT27 JO30 KW30 KZ20 LB28 LC32 LI21 LT20 LU20 LV21 LY25 MC27 MD24 ME22 MK19 MN20 MR27 MT31 MU30 NI28 NL18 NO15 OM23 PK24 PL28 PS29 PT25 QA29 RO24 RS22 RU33 SA24 SC31 SD18 SE24 SI19 SK24 SM27 SO23 ST25 SV28 TL23 TN24 TR26 UA29 VA22 VG24 XK20 YE30"
        .split(" ")
        .map((country) => [country.slice(0, 2), Number(country.slice(2))])
)

/** `text` with every bank account's international number in it hidden. */
export function withoutIbans(text: string) {
    return hidden(text, IBAN_START, ({ index }) => {
        const end = ibanEnd(text, index)
        return end === undefined ? undefined : [index, end]
    })
}

// Where the one that starts at `start` ends, if one does, by its country's
// length and its check digits
function ibanEnd(text: string, start: number) {
    const country = text.slice(start, start + 2).toUpperCase()
    const length = IBAN_LENGTHS.get(country) ?? 0
    let plain = ""
    let end = start
    while (plain.length < length) {
        const character = text[end] ?? ""
        if (/[a-z0-9]/i.test(character)) {
            plain += character.toUpperCase()
        } else if (!/[\s.-]/.test(character) || end - start > length * 2) {
            return undefined
        }
        end += 1
    }
    return isIban(plain) && !/[a-z0-9]/i.test(text[end] ?? "") ? end : undefined
}

// The number its characters make, with its start moved to its end and its
// letters counted from 10, leaves 1 when it's divided by 97
function isIban(plain: string) {
    const digits = `${plain.slice(4)}${plain.slice(0, 4)}`.replace(
        /[A-Z]/g,
        (letter) => String(letter.charCodeAt(0) - 55)
    )
    const left = [...digits].reduce(
        (total, digit) => (total * 10 + Number(digit)) % 97,
        0
    )
    return left === 1
}

// Words a login code comes with, in an email or a text: not an error's
// code, nor the name of a field
const ABOUT_A_CODE =
    /(?<=^|[^a-z0-9]|\\[nrtbf])(?:(?<!(?:error|status)[ _-])codes?(?!\\{0,8}["']\s{0,8}:)|passcode|otp|2fa|two[ -]factor|authenticat(?:e|ion)|log(?:ging)?[ -]?in|sign(?:ing)?[ -]?in|verify|verification|one[ -]time)(?![a-z0-9])/i

/** Whether `text` says something of a code, as a login's email does. */
export function isAboutACode(text: string) {
    return ABOUT_A_CODE.test(text)
}

// Six digits on their own, together or in two threes, unless what's before
// them says they're a phone number's, its country's code or a 0, an
// invoice's or an order's, or an error's code. One under a `code` in JSON is
// told by what's beside it (./pairs.ts)
const SIX_DIGITS =
    /(?=\d{3})(?<=^|\W|\\[nrtbf])(?<!\d\.)(?<!(?:\+\d{1,3}(?:[ .-]\d{2,4})?|(?<!\d)0\d{2,4})[ .-])(?<!\b(?:invoice|order|receipt|quote|estimate)(?: (?:number|no\.?))?[ #]{1,2})(?<!(?:error|status)[ _-]?code\W{1,3}|code\\{0,8}["']\s{0,8}:\s{0,8}\\{0,8}["']?)(?:\d{6}|\d{3}[ .-]\d{3})(?!\w|[.-]\d)/gi

/** Whether `text` has six digits a login's code could be. */
export function hasSixDigits(text: string) {
    return text.search(SIX_DIGITS) !== -1
}

/**
 * `text` with every six digits in it hidden. A login's code can't be told
 * from any other six but by what's said around it, so all of them go from
 * a text about one (`isAboutACode`).
 */
export function withoutSixDigits(text: string) {
    return text.replace(SIX_DIGITS, SECRET)
}

// A login's code of four digits or more, where its own sentence says that's
// what it is: `Your login code is 4829`, with a line's end or an email's
// markup between them as may be, `4829 is your login code`, and `Use 4829
// to log in`
const SAID_CODES = [
    /(?=\d{4})(?<=\b(?:(?:log[ -]?in|sign[ -]?in|verification|security|access|one[ -]time|confirmation|authentication|2fa|sms|your|this|enter) (?:code|pin)|passcode|otp)(?:(?: [^\s\d.!?]{1,30}){0,4}(?: is| was|:))?(?:\W|\\[nrt]|<[^<>]{0,60}>){1,8})\d{4,8}(?!\w)/gi,
    /(?<![\w.,])\d{4,8}(?= is (?:your|the) (?:[\w-]{1,30} ){0,3}(?:code|pin|passcode)\b)/gi,
    /(?<=\b(?:use|enter|type) )\d{4,8}(?= (?:to (?:finish |complete )?(?:log|sign|verify|confirm)|as your)\b)/gi
]

/** `text` with each login code in it that its sentence says is one hidden. */
export function withoutSaidCodes(text: string) {
    return SAID_CODES.reduce((kept, said) => kept.replace(said, SECRET), text)
}

/**
 * Whether `name` is an error's code, or a status's, which is what someone
 * finding out what went wrong looks for: it says so, or what's beside it
 * explains it (`explained`, by `isExplaining`), as an error's message does.
 */
export function isErrorsCode(name: string, explained: boolean) {
    const plain = normalized(name)
    return (
        /(?:error|status)code$/.test(plain) ||
        (explained && plain.endsWith("code"))
    )
}

/**
 * Whether `value` is a login code under a name like `code`: a text of six
 * digits, which are a place under one like `postal_code`, or of four under
 * `code` itself. A number is an error's, so a route that takes a login's
 * code says its body holds a secret (backend/failures.ts, `holds_secret`).
 */
export function isLoginCode(name: string, value: unknown, explained = false) {
    const plain = normalized(name)
    return (
        typeof value === "string" &&
        !isErrorsCode(name, explained) &&
        /(?<!zip|postal|post)code$/.test(plain) &&
        (/^\s?\d{3}[ .-]?\d{3}\s?$/.test(value) ||
            (plain === "code" && /^\s?\d{4}\s?$/.test(value)))
    )
}
