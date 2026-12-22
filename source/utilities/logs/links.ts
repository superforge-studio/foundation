// What a message says, as the server's logs say it. It imports nothing, so
// whatever sends one can use it (backend/push/send.ts), and a failed query's
// values are read by it too (./errors.ts, ./plain.ts).

// A link's site, and then the rest of it, up to where it ends: a space, or
// what a link is quoted or bracketed by, but for an apostrophe, which one
// can have in it. One can be written without its `https://`, as a meeting's
// often is, and with its slashes escaped, as some JSON has them
const LINKS =
    /(https?:(?:\\{0,8}\/){2}[^\s/?#"'<>\\]{1,255}|\b(?:[\w-]{1,63}\.){1,8}[a-z]{2,24}(?::\d{1,5})?)(?:\\{0,8}\/|[?#])[^\s"<>]*/gi

/**
 * `text` with each link cut to its site: `https://meet.google.com/[link]`.
 * A link in a message can let in whoever has it, like one to join a call or
 * to a page of someone's own, and nothing about it says so. What the
 * message says around it stays.
 */
export function withoutLinks(text: string) {
    return text.replace(LINKS, "$1/[link]")
}
