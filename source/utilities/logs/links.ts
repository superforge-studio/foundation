// What a message says, as the server's logs say it. It imports nothing, so
// whatever sends one can use it (backend/push/send.ts), and a failed query's
// values are read by it too (./errors.ts, ./plain.ts).

// A link's site, and then the rest of it, up to where it ends: a space, or
// what a link is quoted or bracketed by, but for an apostrophe, which one
// can have in it. One can be written without its `https://`, as a meeting's
// often is, and with its slashes escaped, as some JSON has them
const SLASH = String.raw`(?:\\{0,8}\/|\\{1,8}u002f)`
const BARE_SITE = String.raw`\b(?:[\w-]{1,63}\.){1,8}[a-z]{2,24}(?::\d{1,5})?`
const LINKS = new RegExp(
    String.raw`(https?:${SLASH}{2}[^\s/?#"'<>\\]{1,255}|${BARE_SITE})(?:${SLASH}|[?#]|\\{1,8}u00(?:3f|23))[^\s"<>]*`,
    "gi"
)

// One written in an address's encoding, once or several times over, as it is
// inside another address or a posted form. It ends where its field does, or
// at what ends one that isn't, encoded as many times as its own slashes: a
// space of the link's own, `My%20Site`, is encoded once more. A space is a
// `+` in a form
const ENCODED = "%(?:25){0,3}"
const ENCODED_SLASH = `(?:${ENCODED}5c){0,8}${ENCODED}2f`
const ENCODED_SITE = String.raw`(?:(?!${ENCODED}(?:2f|3f|23|5c))[\w.~%-]){1,255}`
const ENCODED_LINKS = new RegExp(
    String.raw`(https?(?::|${ENCODED}3a)(?:${ENCODED_SLASH}){2}${ENCODED_SITE}|${BARE_SITE})(?:${ENCODED}5c){0,8}%(?<times>(?:25){0,3})(?:2f|3f|23)(?:(?!%\k<times>(?:20|0a|0d|22|3c|3e))[^\s"<>&+])*`,
    "gi"
)

/**
 * `text` with each link cut to its site: `https://meet.google.com/[link]`.
 * A link in a message can let in whoever has it, like one to join a call or
 * to a page of someone's own, and nothing about it says so. What the
 * message says around it stays. Only a web link is known for one: not
 * another app's (`tg://`), a number's (`10.0.0.1/…`) or `localhost`'s
 * without `http://`, nor a path that goes on past a space or a line's end.
 */
export function withoutLinks(text: string) {
    return text
        .replace(ENCODED_LINKS, "$1%2F[link]")
        .replace(LINKS, "$1/[link]")
}
