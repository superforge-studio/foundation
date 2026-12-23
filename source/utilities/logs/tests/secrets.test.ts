import { describe, expect, test } from "vitest"
import { SECRET } from "../names"
import { scrubText } from "../secrets"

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
        ["Your verification code: 482-913.", "482-913"],
        ["Your code: 482 913 2026 Example Inc.", "482 913"],
        ["2026 Your code 1 482913", "482913"]
    ])("a code said beside what it's for: %s", (text, code) => {
        hides(text, code)
    })

    test.each([
        "Your login code is 4829",
        "Your login code for Example is: 4829.",
        "Your verification code:\n\n4829\n\nIt works once.",
        "<p>Your code is</p><p><b>4829</b></p>",
        '{"text":"Your code:\\n4829"}',
        "4829 is your Example login code",
        "Use 4829 to log in",
        "Enter 4829 to verify your number",
        "Body=Your+login+code+is+4829",
        "Your PIN is 4829",
        'Sent {"code":"4829"}',
        "login_code=4829",
        "user[code]=482913"
    ])("a code of four digits, where it's said to be one: %s", (text) => {
        hides(text, text.includes("4829") ? "4829" : "482913")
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

    test("one whose name is encoded, once or more, or in brackets", () => {
        for (const name of [
            "user[token]",
            "card[cvc]",
            "user[pin]",
            "user.pass",
            "password",
            "user[password][first]",
            "code"
        ]) {
            // Every character of it, as well as its brackets
            const whole = [...name]
                .map((letter) => `%${letter.charCodeAt(0).toString(16)}`)
                .join("")
            const twice = encodeURIComponent(encodeURIComponent(name))
            for (const written of [
                name,
                encodeURIComponent(name),
                twice,
                encodeURIComponent(twice),
                whole,
                encodeURIComponent(whole)
            ]) {
                hides(`${written}=314z&email=a%40b.co`, "314z")
                hides(`https://a.example/cb?a=1&${written}=314z`, "314z")
            }
        }
        // And a list of them, whichever way a form writes one
        for (const written of [
            "tokens%5B%5D",
            "api_keys%5B0%5D",
            "user%255Btokens%255D%255B12%255D",
            "card[cvc][0]",
            "pins[]",
            "tokens"
        ]) {
            hides(`${written}=314z&email=a%40b.co`, "314z")
            hides(`https://a.example/cb?a=1&${written}=314z`, "314z")
            hides(`{"${written}":"314z"} sent`, "314z")
        }
        hides('Sent {"user[token]":"314z"}', "314z")
        hides('Sent {"card%5Bcvc%5D":"314"}', "314")
        hides("user%5Btoken%5D: 314z", "314z")
        const kept =
            "contact%5Bemail%5D=ada%40example.com&billing[state]=IL&tokens=512&tags%5B%5D=new"
        expect(scrubText(kept)).toBe(kept)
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

    test("a list, an object, and a field named beside its value", () => {
        hides('Bad: {"password":["hun]ter2"],"email":"a@b.co"}', "ter2")
        hides('Bad: {"credentials":{"user":"a","word":"hunter2"}}', "hunter2")
        hides('Bad: {"API key":"hunter2"}', "hunter2")
        hides('Bad: {"password":"true-hunter2"}', "hunter2")
        hides('Bad: {"token": tabc123}', "abc123")
        hides('Bad: {"name":"password","value":"hunter2"}', "hunter2")
        hides('Bad: {"value":"hunter2","name":"password"}', "hunter2")
        const answers =
            'Bad: [{"value":"Ada","name":"first"},{"value":"[secret]","name":"password"}]'
        expect(scrubText(answers.replace(SECRET, "hunter2"))).toBe(answers)
        // OAuth's own, which are an error's code and a state anywhere else
        hides('Sent {"grant_type":"x","code":"9f8e7d"}', "9f8e7d")
        hides('Got {"code":"9f8e7d","state":"s3cr3t"}', "s3cr3t")
        const kept = 'Got {"tokens": 512, "token": null, "code":"23505"}'
        expect(scrubText(kept)).toBe(kept)
    })

    test.each([
        "<user><password>hunter2</password></user>",
        '--b\r\nContent-Disposition: form-data; name="password"\r\n\r\nhunter2\r\n--b--',
        "X-Hook-Signature: hunter2=",
        "x-hub-signature-256: sha256=hunter2",
        "my password is hunter2",
        "API key = hunter2",
        "Password:     hunter2",
        "smtp_pass=hunter2",
        "smtp-pass: hunter2",
        '{"smtpPass":"hunter2"} sent',
        "Password:\r\n\r\n\thunter2",
        'Failed: {"text":"Password:\\nhunter2"}',
        "Bearer hunter2",
        "/x?password=it'shunter2",
        "postgres://app:p@ss/hunter2@db.example/app",
        "https://jmt17.google.com/fcm/send/hunter2"
    ])("a secret in some other writing: %s", (text) => {
        hides(text, "hunter2")
    })

    test("one straight after a line's end that JSON wrote", () => {
        const key = `sk_live_${"a1".repeat(12)}`
        const text = `Card:\n4242424242424242\nCode:\n482913\n${key}`
        const scrubbed = scrubText(`Sent ${JSON.stringify({ text })}`)
        expect(scrubbed).not.toMatch(/4242|482913|sk_live/)
    })

    test("one in an address's encoding, however deep, and what's beside it", () => {
        const text = "My code is 482913, card 4242 4242 4242 4242."
        const form = new URLSearchParams({ From: "+15551234567", Body: text })
        expect(scrubText(form.toString())).toBe(
            `From=%2B15551234567&Body=My+code+is+${SECRET}%2C+card+${SECRET}.`
        )
        hides(`/search?q=${encodeURIComponent(text)}`, "482913")
        const inside = encodeURIComponent("https://a.co/cb?code=abc123")
        hides(`/go?to=${encodeURIComponent(`/x?to=${inside}`)}`, "abc123")
        // Half an emoji, and what isn't UTF-8, are no way around it
        hides("Body=code+482913+%F0%9F", "482913")
        hides("Body=%FFcode%20482913", "482913")
        hides("Body=%F0%9F%98%80+code+482913\ud83d", "482913")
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

    test("where a Slack channel takes its posts", () => {
        const text =
            "POST https://hooks.slack.com/services/T012/B345/abcXYZ 404"
        expect(scrubText(text)).toBe(
            `POST https://hooks.slack.com/${SECRET} 404`
        )
        hides("url=https%3A%2F%2Fhooks.slack.com%2Fservices%2FT0%2Fabc", "abc")
    })
})

describe("what moves money", () => {
    test.each([
        "4242 4242 4242 4242",
        "4242  4242  4242  4242",
        "4242\u00a04242\u00a04242\u00a04242",
        "4242.4242.4242.4242",
        "4242 4242-4242-4242",
        "4242424242424242",
        "5555-5555-5555-4444",
        "378282246310005",
        "DE89 3704 0044 0532 0130 00",
        "de89 3704 0044 0532 0130 00",
        "GB29NWBK60161331926819"
    ])("a card's or a bank account's number: %s", (number) => {
        hides(`Paid with ${number}.`, number)
        // Beside its expiry, a count, or another word
        hides(`${number} 12/28 123`, number)
        hides(`1 ${number}`, number)
        hides(`${number} PAID 500`, number)
        hides(`${number} ${number}`, number)
    })

    test("an account's number by what it's called", () => {
        hides("My account number is 000123456789", "000123456789")
        hides("routing no. 021000021", "021000021")
        hides("account: 000123456789", "000123456789")
        hides("Acct # 000123456789", "000123456789")
        hides("Its CVV is 123", "123")
    })
})

test.each([
    // A token whose start or end is like an ID's, and one beside an ID
    "SM8f3a1c9e7b5d2046a8c0e2f4b6d81357aB3dE5fG7hJ9kL1mN",
    "msg_p5jXN8AQM9LWM0D4loKWxJek7ZkQ2eZvKYlo2C9aB3dE5fGh",
    "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7d-SM8f3a1c9e7b5d2046a8c0e2f4b6d81357",
    // One too short to be told by its length, beside an ID: letters and
    // digits, base64url, hex and small letters with digits, and base32
    "1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c-9aLm3kPqRs7tUvWx2yZaB4",
    "1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c-9a_m3k-qRs7tU_Wx2yZaB",
    "9f86d081884c7d659a2feaa0c55ad015-SM8f3a1c9e7b5d2046a8c0e2f4b6d81357",
    "evt_1Qx7Zk2eZvKYlo2C9aB3dE5f-cm4zxkq2p000108l5h3v7ab9d",
    "SM8f3a1c9e7b5d2046a8c0e2f4b6d81357-MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U",
    // A run named for what opens something, and for a record beside it
    "cal-booking-created-9aLm3kPqRs7tUvWx2yZaB4",
    "cal-booking-9aLm3kPqRs7tUvWx2yZaB4-1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c",
    // A Twilio account's ID, made up here, since GitHub refuses one that's
    // written out
    `AC${"0123456789abcdef".repeat(2)}`
])("a token isn't taken for an ID: %s", (text) => {
    expect(scrubText(text)).toBe(SECRET)
})

test("a Twilio account's ID is hidden after a line's end in JSON", () => {
    const account = `AC${"0123456789abcdef".repeat(2)}`
    for (const text of [`hi\n${account}`, JSON.stringify(`hi\n${account}`)]) {
        expect(scrubText(text)).not.toContain(account)
    }
})

// A login link, however it's written on its way into an error or a request
test.each([
    "https://app.example/login#k3y-for-ada",
    "https://app.example/login?to=%2Fadmin#k3y-for-ada",
    String.raw`{"link":"https:\/\/app.example\/login#k3y-for-ada"}`,
    String.raw`{"link":"https:\u002F\u002Fapp.example\u002Flogin#k3y-for-ada"}`,
    "/go?to=https%3A%2F%2Fapp.example%2Flogin%23k3y-for-ada&name=Ada",
    "to=https%253A%252F%252Fapp.example%252Flogin%2523k3y-for-ada"
])("a login link loses its token: %s", (text) => {
    const said = scrubText(text)
    expect(said).toContain("app.example")
    expect(said).not.toContain("k3y")
})

describe("what stays, being only about a person", () => {
    test.each([
        "Ada Lovelace <ada@example.com>, +1 (555) 123-4567, 555-123-4567",
        "Can I move Friday's appointment to 3:30? My order is 482913.",
        "/api/contacts?email=ada%40example.com&text=blue+door&page=2",
        "555-123-4567 555-123-4568, 415 555 0132",
        "+4915112345678, +5511987654321, your code: +1 555 123 4567",
        "12 Analytical Way, Springfield, IL 62704, state: IL",
        "Your account 123456 is overdue. Is the password reset?",
        "It costs 42.42424242424242, or 50% off, C++ and Q&A",
        "duplicate key value violates unique constraint, code 23505",
        "Twilio said 21610: the number has unsubscribed",
        "Log in to pay invoice 300417, or invoice #300417 or order no. 300418",
        "Your discount code is 2024. Error code: 5002. Postal code 2000",
        "Error code 131047: Re-engagement message. status_code=250003",
        "Your code expired in 2026",
        "bypass: maybe, compass=north",
        "1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c",
        // Records' IDs whose digits are a card's and a bank account's
        "46443375-5690-4696-8929-4b4eb29b64ca",
        "/api/contacts/be053716-17c5-4ffd-a86d-835f8659976e?page=2",
        "tell-team-of-new-member-46443375-5690-4696-8929-4b4eb29b64ca",
        "contact_1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c",
        "0102018f1b2c3d4e-1b2c3d4e-5f60-7181-92a3-b4c5d6e7f809-000000",
        "Next session: Tuesday at 3pm. Signature: Ada Lovelace",
        "To verify my number: 0482 913 123, 07700 900 123, +44 7700 900 123",
        "SM0123456789abcdef0123456789abcdef",
        // Runs named for another service's ID of a text, a recording or an
        // event, which open nothing
        "keep-twilio-text-SM8f3a1c9e7b5d2046a8c0e2f4b6d81357",
        "mark-twilio-text-status-MM8f3a1c9e7b5d2046a8c0e2f4b6d81357-delivered",
        "keep-call-recording-RE8f3a1c9e7b5d2046a8c0e2f4b6d81357",
        "tell-team-held-text-1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c-2026-12-22",
        "send-digest-2026-12-22-1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c",
        "sendReminderEmailToContact-1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c",
        "1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c-20261222T143055123Z",
        "1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c-kitchen1_bathroom2_photo3.jpg",
        "1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c-DSC04021_DSC04022_DSC04023.jpg",
        "1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c-KitchenRenovationQuote2024.pdf",
        "1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c-IMG4021_Front_Door_Before.jpg",
        "Invoice_300417_Ada_Lovelace_Kitchen_1f0c9f52-7b1c-4b61-9f6e-0d8f6c1a2b3c",
        "record-complaint-resend-complaints-msg_p5jXN8AQM9LWM0D4loKWxJek-0",
        "take-zernio-event-zernio-evt_1Qx7Zk2eZvKYlo2C9aB3dE5f",
        "2026-12-22T09:30:00.000Z, 1766395800000",
        "<CAF8x7Jq2Lk9PzVnQw3RtYbHsD5mGcXe0uAiTf4oNvKjWlEr1B@mail.example>",
        "Screenshot_2026-12-22_front_door_before_Repainting_1.png",
        "https://example.com/pricing#what-is-included-in-the-price"
    ])("%s", (text) => {
        expect(scrubText(text)).toBe(text)
    })
})
