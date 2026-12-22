import { DrizzleQueryError } from "drizzle-orm/errors"
import { Hono } from "hono"
import { expect, test, vi } from "vitest"
import { z } from "zod"
import { standInInfra } from "@/backend/infra"
import { mcpWith } from "@/backend/mcp"
import { testApi } from "@/backend/tests/support/api"
import { logInAs, sessionCookie } from "@/backend/tests/support/login"
import { listenToLogs } from "@/backend/tests/support/logs"
import { answerUnexpected, failure, validated } from "../failures"
import { about } from "../request-facts"

// What the logs hold of a request that went wrong: whose it was, what they
// sent and what refused it, so someone's trouble is found by their email.
// And what they never do: a login's code, its link, a session or a token,
// even those a request carried or an answer held.

const ADA = "ada@example.com"

// A route about a contact, which refuses, and one that breaks
const contacts = new Hono()
    .onError(answerUnexpected)
    .post(
        "/contacts/:id/texts",
        validated("json", z.object({ body: z.string().min(1) })),
        (context) => {
            about(context, {
                contact_id: context.req.param("id"),
                phone: "+15551234567"
            })
            return failure(context, 409, "unsubscribed", "They unsubscribed", {
                retry_after: 60
            })
        }
    )
    .post(
        "/contacts",
        validated("json", z.object({ email: z.string() })),
        () => {
            throw new DrizzleQueryError(
                "insert into contacts (email) values ($1)",
                [ADA],
                new Error("relation missing")
            )
        }
    )

function sent(json: unknown, headers: Record<string, string> = {}) {
    return {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Real-IP": "203.0.113.7",
            "User-Agent": "A phone",
            ...headers
        },
        body: JSON.stringify(json)
    }
}

test("a refusal says which request it was, whose, about whom, what they sent, and why", async () => {
    const logs = listenToLogs()
    await contacts.request("/contacts/c1/texts?from=list", sent({ body: "Hi" }))
    expect(logs.lines()).toEqual([
        {
            level: "info",
            message: "A request was refused",
            method: "POST",
            path: "/contacts/c1/texts",
            query: "?from=list",
            ip: "203.0.113.7",
            user_agent: "A phone",
            contact_id: "c1",
            phone: "+15551234567",
            submitted: { body: "Hi" },
            status: 409,
            reason: "unsubscribed",
            problem: "They unsubscribed",
            retry_after: 60
        }
    ])
})

test("input that doesn't fit is logged as it was sent, with what didn't", async () => {
    const logs = listenToLogs()
    await contacts.request(
        "/contacts/c1/texts",
        sent({ body: "", from: "Ada", card_number: "4242424242424242" })
    )
    expect(logs.lines("A request was refused")).toMatchObject([
        {
            status: 400,
            reason: "invalid",
            submitted: { body: "", from: "Ada", card_number: "[secret]" },
            issues: [{ path: ["body"] }]
        }
    ])
})

test("a card or a code someone sends is hidden however it's sent, and what's around it isn't", async () => {
    const logs = listenToLogs()
    const typed = "my card is 4242 4242 4242 4242 12/28, my code 482913"
    await contacts.request(
        `/contacts/c1/texts?${new URLSearchParams({ q: typed })}`,
        sent({ body: "", from: typed })
    )
    const [line] = logs.lines("A request was refused")
    expect(line).toMatchObject({
        query: "?q=my+card+is+[secret]+12%2F28%2C+my+code+[secret]",
        submitted: { from: "my card is [secret] 12/28, my code [secret]" }
    })
})

test("a secret under an encoded name is hidden in a query and a webhook's payload", async () => {
    const logs = listenToLogs()
    const { api } = await testApi({
        webhook_sources: [
            {
                name: "sample",
                verify: () => ({
                    ok: false,
                    error: { reason: "bad-signature", problem: "Not its own" }
                }),
                deliveryId: () => null,
                events: () => ({ ok: true, data: [] })
            }
        ]
    })
    const form =
        "contact%5Bemail%5D=ada%40example.com&user%5Btoken%5D=abc123&card%5Bcvc%5D=314&user%255Bpin%255D=9876"
    await api.request(`/api/webhooks/sample?${form}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form
    })
    const kept =
        "contact%5Bemail%5D=ada%40example.com&user%5Btoken%5D=[secret]&card%5Bcvc%5D=[secret]&user%255Bpin%255D=[secret]"
    expect(logs.lines("A webhook was turned away")).toMatchObject([
        { query: `?${kept}`, payload: kept }
    ])
})

test("a route that throws is logged with what it was sent, and its query's values", async () => {
    const logs = listenToLogs()
    const response = await contacts.request("/contacts", sent({ email: ADA }))
    expect(logs.lines("A route threw")).toMatchObject([
        {
            submitted: { email: ADA },
            error: { message: "relation missing", params: [ADA] }
        }
    ])
    // The logs alone: whoever called learns only that it failed
    expect(await response.text()).not.toContain(ADA)
})

test("a refusal names who's logged in, whether their role or their input was refused", async () => {
    const api = await testApi()
    const { id, cookie } = await logInAs(api, ADA, "member")
    const logs = listenToLogs()
    await api.api.request(
        "/api/users/ada/login-links",
        sent({}, { cookie, Origin: "http://localhost" })
    )
    expect(logs.lines("A request was refused")).toMatchObject([
        { reason: "not-permitted", user_id: id, user_email: ADA, area: "team" }
    ])
})

test("an address that isn't on the team is logged, and a visitor no one logged in isn't", async () => {
    const { api } = await testApi()
    const logs = listenToLogs()
    await api.request("/api/users")
    expect(logs.lines()).toEqual([])
    await api.request("/api/auth/start", sent({ email: "bob@example.com" }))
    expect(logs.lines("A request was refused")).toMatchObject([
        { reason: "not-listed", email: "bob@example.com", ip: "203.0.113.7" }
    ])
})

test("no login's code, link, session or token is ever handed to the logs", async () => {
    const infra = standInInfra()
    const api = await testApi({ infra })
    const { cookie } = await logInAs(api, ADA)
    const logs = listenToLogs()
    const secrets = [cookie.replace("session=", "")]
    const start = async () => {
        const started = await api.client.api.auth.start.$post({
            json: { email: ADA }
        })
        const answer = await started.json()
        if (!("development" in answer) || !answer.development?.link) {
            throw new Error("The stand-in answers the code and the link")
        }
        const { code, link } = answer.development
        const token = link.split("#")[1] ?? ""
        secrets.push(code, token)
        return { code, token }
    }
    const verify = async (json: Record<string, unknown>) => {
        const verified = await api.api.request("/api/auth/verify", sent(json))
        if (verified.status === 200) {
            secrets.push(sessionCookie(verified).replace("session=", ""))
        }
        return verified.status
    }

    // By the code, after a wrong one, a badly typed one and one that broke
    const first = await start()
    const wrong = first.code === "123987" ? "123988" : "123987"
    secrets.push(wrong, "12398x")
    expect(await verify({ email: ADA, code: wrong })).toBe(400)
    // Sent as a number, which the logs show anywhere else, as an error's
    expect(await verify({ email: ADA, code: Number(wrong) })).toBe(400)
    expect(await verify({ email: ADA, code: "12398x" })).toBe(400)
    const verifying = vi
        .spyOn(infra, "verifyLogin")
        .mockRejectedValueOnce(new Error("It broke"))
    expect(await verify({ email: ADA, code: first.code })).toBe(500)
    verifying.mockRestore()
    expect(await verify({ email: ADA, code: first.code })).toBe(200)

    // By the link, and again once it's spent
    const second = await start()
    expect(await verify({ token: second.token })).toBe(200)
    expect(await verify({ token: second.token })).toBe(400)

    // A link someone makes in a browser, and one a script makes with an API
    // token, through the app's MCP, whose answers hold them
    const browser = { cookie, Origin: "http://localhost" }
    const made = await api.api.request(
        "/api/users/ada/login-links",
        sent({}, browser)
    )
    const { link } = z.object({ link: z.string() }).parse(await made.json())
    secrets.push(link.split("#")[1] ?? "")
    const minted = await api.api.request(
        "/api/account/tokens",
        sent(
            { name: "A script", scopes: ["read", "act"], expires_in_days: 30 },
            browser
        )
    )
    const { token } = z.object({ token: z.string() }).parse(await minted.json())
    secrets.push(token)
    const called = await mcpWith(api.api).request(
        "http://localhost/admin/mcp",
        sent(
            {
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: {
                    name: "call_api",
                    arguments: {
                        method: "POST",
                        path: "/api/users/ada/login-links",
                        body: {}
                    }
                }
            },
            {
                Authorization: `Bearer ${token}`,
                Accept: "application/json, text/event-stream"
            }
        )
    )
    const answered = /\/login\?[^#\s]*#([\w-]+)/.exec(await called.text())
    secrets.push(answered?.[1] ?? "The MCP made no link")

    // All of it was logged, and none of the secrets, before the logs took
    // any out of what they were given
    expect(logs.lines("Logged in")).toHaveLength(2)
    expect(logs.lines("Login link made")).toHaveLength(2)
    expect(logs.lines("Claude called the API")).toMatchObject([
        { user_email: ADA, path: "/api/users/ada/login-links", status: 200 }
    ])
    expect(logs.lines("A request was refused")).toMatchObject([
        { reason: "wrong-code", email: ADA, with: "code" },
        { reason: "invalid" },
        { reason: "invalid" },
        { reason: "no-link", with: "link" }
    ])
    const handed = logs.handed()
    for (const secret of secrets) {
        expect(secret.length).toBeGreaterThan(5)
        expect(handed).not.toContain(secret)
    }
})

test("a login email that reaches the logs some other way loses its code and its link", async () => {
    const email = {
        to: ADA,
        subject: "482913 is your login code",
        text: "Enter 482913, or open https://app.example/login?to=/admin#fake-one-time-token",
        html: '<p>Your code</p><b>482913</b><a href="https://app.example/login#fake-one-time-token">Log in</a>'
    }
    const infra = standInInfra()
    vi.spyOn(infra, "startLogin").mockRejectedValue(
        Object.assign(new Error(`Not sent: ${JSON.stringify(email)}`), {
            email,
            body: JSON.stringify(email)
        })
    )
    const api = await testApi({ infra })
    api.team.push({
        slug: "ada",
        first_name: "Ada",
        last_name: "Example",
        email: ADA,
        role: "owner"
    })
    const logs = listenToLogs()
    await api.api.request("/api/auth/start", sent({ email: ADA }))
    const line = JSON.stringify(logs.lines("A route threw"))
    expect(line).toContain("is your login code")
    expect(line).toContain(ADA)
    expect(line).not.toContain("482913")
    expect(line).not.toContain("fake-one-time-token")
})
