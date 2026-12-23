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
    ["join meet.google.com%2Fabc-defg-hij", "join meet.google.com%2F[link]"],
    // Up to where it ends, and not the words after it
    [
        "Body=See+https%3A%2F%2Fapp.example%2Fk3y+and+call+Ada+at+555-123-4567",
        "Body=See+https%3A%2F%2Fapp.example%2F[link]+and+call+Ada+at+555-123-4567"
    ],
    [
        "See%20https%3A%2F%2Fapp.example%2Fk3y%0AThanks%2C%20Ada",
        "See%20https%3A%2F%2Fapp.example%2F[link]%0AThanks%2C%20Ada"
    ],
    [
        "a=%7B%22join%22%3A%22https%3A%2F%2Fapp.example%2Fk3y%22%2C%22name%22%3A%22Ada%22%7D",
        "a=%7B%22join%22%3A%22https%3A%2F%2Fapp.example%2F[link]%22%2C%22name%22%3A%22Ada%22%7D"
    ],
    // And not at a space of its own
    [
        "Body=See+https%3A%2F%2Fapp.example%2FMy%2520Site%2Fk3y%3Fe%3Dk4z+now",
        "Body=See+https%3A%2F%2Fapp.example%2F[link]+now"
    ],
    [
        "to=https%253A%252F%252Fapp.example%252FMy%252520Site%252Fk3y%2520now",
        "to=https%253A%252F%252Fapp.example%2F[link]%2520now"
    ],
    [
        "https%3A%5C%2F%5C%2Fapp.example%5C%2Fk3y",
        "https%3A%5C%2F%5C%2Fapp.example%2F[link]"
    ],
    [
        String.raw`{"url":"https:\/\/app.example\u003Fk3y"}`,
        String.raw`{"url":"https:\/\/app.example/[link]"}`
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
    for (const part of [
        "a-",
        "a.",
        "https:",
        "https://a",
        "\\",
        "a.com\\",
        "https%3A%2F%2F",
        "%2541",
        "%25",
        "%5C"
    ]) {
        const text = part.repeat(20_000)
        const started = performance.now()
        withoutLinks(text)
        withoutLinks(`https%3A%2F%2F${text}`)
        expect(performance.now() - started).toBeLessThan(500)
    }
})
