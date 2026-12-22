import { describe, expect, test } from "vitest"
import { SECRET, scrubText } from "../secrets"

// What the logs and the traces never hold, told by its name or its shape,
// and what they keep: everything that's only about a person

// A login link's token as Infra makes one, and a session's: 32 random bytes
// in base64url
const LOGIN_TOKEN = "qX3v-8KpZ0aB7nR_tYw2LmC5dEfGhJ9sUiO1VkNbQrT"

/** Every secret in `text` replaced, with none of `secret` left */
function hides(text: string, secret: string) {
    const scrubbed = scrubText(text)
    expect(scrubbed).not.toContain(secret)
    expect(scrubbed).toContain(SECRET)
    return scrubbed
}

describe("what lets someone in", () => {
    test("a login email's code and link, wherever its text ends up", () => {
        const email = `Your login code for Example\n\nEnter 482 913 to log in, or 482913, or open this link:\nhttps://app.example/login?to=/admin#${LOGIN_TOKEN}\n\nIt works once.`
        const scrubbed = hides(email, LOGIN_TOKEN)
        expect(scrubbed).not.toMatch(/482 ?913/)
        expect(scrubbed).toContain("https://app.example/login?to=/admin#")
        expect(scrubbed).toContain("It works once.")
    })

    test("its HTML, its JSON, and a link inside another address", () => {
        const link = `https://app.example/login#${LOGIN_TOKEN}`
        hides(`<p>Your code</p><p>482913</p><a href="${link}">`, "482913")
        hides(`<p>Your code</p><p>482913</p><a href="${link}">`, LOGIN_TOKEN)
        hides(JSON.stringify({ html: `<a href="${link}">` }), LOGIN_TOKEN)
        hides(
            `https://click.example/?u=${encodeURIComponent(link)}`,
            LOGIN_TOKEN
        )
    })

    test("a login link's token of any length", () => {
        hides("https://app.example/login?to=/admin#short-one", "short-one")
    })

    test.each([
        ["482913 is your login code", "482913"],
        ["Your code is:482913", "482913"],
        ["Your verification code: 482-913.", "482-913"]
    ])("a code said beside what it's for: %s", (text, code) => {
        hides(text, code)
    })

    test.each([
        ["/oauth/callback?code=abc123&state=xyz789", ["abc123", "xyz789"]],
        ["https://s3.example/a?X-Amz-Signature=abc123", ["abc123"]],
        ["https://s3.example/a?X-Amz-Credential=abc123", ["abc123"]],
        ["https://api.example/v2?api_key=abc123&email=a@b.co", ["abc123"]],
        ["https://api.example/v2?KEY=abc123", ["abc123"]],
        ["grant_type=x&refresh_token=abc123", ["abc123"]],
        ["https://a.example/?to=%2Fbook%3Ftoken%3Dabc123%26a%3D1", ["abc123"]]
    ])("an address's or a form's credential: %s", (text, secrets) => {
        for (const secret of secrets) {
            hides(text, secret)
        }
    })

    test.each([
        "Authorization: Bearer abc.def-123456",
        "authorization: Basic dXNlcjpwYXNzd29yZDE=",
        "Cookie: session=abc; visitor=def",
        '{"set-cookie":"session=abc.def-123456; Path=/"}',
        "postgres://app:abc.def-123456@db.example:5432/app"
    ])("a header or an address with a password: %s", (text) => {
        const scrubbed = scrubText(text)
        expect(scrubbed).not.toMatch(/abc|def|dXNl/)
        expect(scrubbed).toContain(SECRET)
    })

    test.each([
        `api_${"a1B2".repeat(11)}`,
        `sf_secret_${"a".repeat(32)}`,
        `sf_test_${"a".repeat(32)}`,
        "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
        `sk_live_${"a1".repeat(12)}`,
        `sk-ant-api03-${"a1B2-".repeat(8)}`,
        `AIza${"a1B2_".repeat(7)}`,
        `ghp_${"a1".repeat(18)}`,
        "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
        LOGIN_TOKEN,
        "a3f5".repeat(16)
    ])("a key, a token or a hash, on its own: %s", (secret) => {
        hides(`It said ${secret}, then stopped`, secret)
    })

    test("a private key, whole or cut off", () => {
        const key =
            "-----BEGIN PRIVATE KEY-----\nMIIEvQ\nIBADAN\n-----END PRIVATE KEY-----"
        expect(scrubText(`${key} after`)).toBe(`${SECRET} after`)
        expect(scrubText(key.slice(0, 40))).toBe(SECRET)
    })

    test("a secret by its name, in JSON however it's quoted", () => {
        const body = JSON.stringify({ email: "ada@example.com", token: "a b" })
        const kept = `{"email":"ada@example.com","token":"${SECRET}"}`
        expect(scrubText(body)).toBe(kept)
        expect(scrubText(JSON.stringify({ body }))).toBe(
            JSON.stringify({ body: kept })
        )
        // Cut off before its quote, and as Node prints an object
        hides('{"client_secret":"abc def', "def")
        hides("{ password: 'abc def' }", "def")
        hides('{"pin": 1234}', "1234")
    })

    test("where a browser takes its notifications", () => {
        for (const host of [
            "fcm.googleapis.com/fcm/send",
            "web.push.apple.com",
            "updates.push.services.mozilla.com/wpush/v2"
        ]) {
            hides(`https://${host}/abc-123`, "abc-123")
        }
    })
})

describe("what moves money", () => {
    test.each([
        "4242 4242 4242 4242",
        "4242424242424242",
        "5555-5555-5555-4444",
        "378282246310005",
        "DE89 3704 0044 0532 0130 00",
        "GB29NWBK60161331926819"
    ])("a card's or a bank account's number: %s", (number) => {
        hides(`Paid with ${number}.`, number)
    })

    test("an account's number by what it's called", () => {
        hides("My account number is 000123456789", "000123456789")
        hides("routing no. 021000021", "021000021")
    })
})

describe("what stays, being only about a person", () => {
    test.each([
        "Ada Lovelace <ada@example.com>, +1 (555) 123-4567, 555-123-4567",
        "Can I move Friday's appointment to 3:30? My order is 482913.",
        "/api/contacts?email=ada%40example.com&text=blue+door&page=2",
        "12 Analytical Way, Springfield, IL 62704, state: IL",
        "duplicate key value violates unique constraint, code 23505",
        "Twilio said 21610: the number has unsubscribed",
        "1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c",
        "SM0123456789abcdef0123456789abcdef",
        "2026-12-22T09:30:00.000Z, 1766395800000",
        "<CAF8x7Jq2Lk9PzVnQw3RtYbHsD5mGcXe0uAiTf4oNvKjWlEr1B@mail.example>",
        "Screenshot_2026-12-22_front_door_before_Repainting_1.png",
        "https://example.com/pricing#what-is-included-in-the-price"
    ])("%s", (text) => {
        expect(scrubText(text)).toBe(text)
    })
})
