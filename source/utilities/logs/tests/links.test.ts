import { expect, test } from "vitest"
import { withoutLinks } from "../links"

// What a message says, as the logs say it: every link cut to its site, and
// nothing else touched

test.each([
    [
        "Book again: https://example.com/book?for=1.abcDEF_123 any time.",
        "Book again: https://example.com/[link] any time."
    ],
    [
        "Join at meet.google.com/abc-defg-hij, or call us",
        "Join at meet.google.com/[link] or call us"
    ],
    ["(<https://x.example.com/link/k3y>)", "(<https://x.example.com/[link]>)"],
    [
        '{"uri":"https://api.twilio.com/2010-04-01/x.mp3","code":20404}',
        '{"uri":"https://api.twilio.com/[link]","code":20404}'
    ],
    ["https://example.com?key=1", "https://example.com/[link]"],
    ["https://example.com/o'brien-k3y now", "https://example.com/[link] now"],
    [
        String.raw`{"url":"https:\/\/meet.example.com\/k3y","to":"Ada"}`,
        String.raw`{"url":"https:\/\/meet.example.com/[link]","to":"Ada"}`
    ],
    [
        String.raw`{"url":"https:\u002F\u002Fmeet.example.com\u002Fk3y"}`,
        String.raw`{"url":"https:\u002F\u002Fmeet.example.com/[link]"}`
    ],
    [
        "to=https%3A%2F%2Fapp.example%2Freset%3Ftoken%3Dk3y&name=Ada",
        "to=https%3A%2F%2Fapp.example%2F[link]&name=Ada"
    ],
    [
        "to=https%253A%252F%252Fapp.example%253A3000%252Flogin%2523k3y now",
        "to=https%253A%252F%252Fapp.example%253A3000%2F[link] now"
    ],
    ["join meet.google.com%2Fabc-defg-hij", "join meet.google.com%2F[link]"]
])("cuts the links of %s", (text, without) => {
    expect(withoutLinks(text)).toBe(without)
})

test("leaves what isn't a link", () => {
    const text =
        "Hi Maria,\nIt's $480 and/or 10.5/11 for you at maria@example.com. See example.com!"
    expect(withoutLinks(text)).toBe(text)
})

test("reads a long text of almost-links at once", () => {
    for (const part of [
        "a-",
        "a.",
        "https:",
        "https://a",
        "\\",
        "a.com\\",
        "https%3A%2F%2F",
        "%2541",
        "%25"
    ]) {
        const text = part.repeat(20_000)
        const started = performance.now()
        withoutLinks(text)
        withoutLinks(`https%3A%2F%2F${text}`)
        expect(performance.now() - started).toBeLessThan(500)
    }
})
