// What a message says, as the server's logs say it. It imports nothing, so
// whatever sends one can use it (backend/push/send.ts).

// A link's site, and then the rest of it, up to where it ends: a space, or
// what a link is quoted or bracketed by. One can be written without its
// `https://`, as a meeting's often is
const LINKS =
    /(https?:\/\/[^\s/?#"'<>]{1,255}|\b(?:[\w-]{1,63}\.){1,8}[a-z]{2,24}(?::\d{1,5})?)[/?#][^\s"'<>]*/gi

/**
 * `text` with each link cut to its site: `https://meet.google.com/[link]`.
 * A link in a message can let in whoever has it, like one to join a call or
 * to a page of someone's own, and nothing about it says so. What the
 * message says around it stays.
 */
export function withoutLinks(text: string) {
    return text.replace(LINKS, "$1/[link]")
}
