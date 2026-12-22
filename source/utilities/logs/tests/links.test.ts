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
    ]
])("cuts the links of %s", (text, without) => {
    expect(withoutLinks(text)).toBe(without)
})

test("leaves what isn't a link", () => {
    const text =
        "Hi Maria,\nIt's $480 and/or 10.5/11 for you at maria@example.com. See example.com!"
    expect(withoutLinks(text)).toBe(text)
})

test("reads a long text of almost-links at once", () => {
    for (const part of ["a-", "a.", "https:", "https://a", "\\", "a.com\\"]) {
        const text = part.repeat(20_000)
        const started = performance.now()
        withoutLinks(text)
        expect(performance.now() - started).toBeLessThan(500)
    }
})
