import { afterEach, expect, type MockInstance, test, vi } from "vitest"
import { logFailure, logMiss } from "@/backend/misses/log"
import { logLine } from "@/utilities/logs/line"

// Each request nothing answers, and each one that fails, logged on one
// line, with what tells who sent it and what they asked for, and none of
// the secrets an address or a header can carry

afterEach(() => {
    vi.restoreAllMocks()
})

// The one line a spy on the console was given, as the server writes it: its
// message, and its facts beside it
function logged(spy: MockInstance<(...data: unknown[]) => void>) {
    expect(spy).toHaveBeenCalledOnce()
    const line = logLine("info", spy.mock.calls[0] ?? [])
    const { message, level: _level, ...facts } = JSON.parse(line)
    return { message, line, facts }
}

test("a webhook sent to the wrong address is a warning, with why", () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {})
    logMiss(
        new Request(
            "https://example.com/webhooks/stripe?key=hidden&email=ada%40example.com&card%5Bcvc%5D=hidden",
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Content-Length": "2",
                    "Stripe-Signature": "t=1,v1=hidden",
                    "X-Real-IP": "203.0.113.7",
                    "User-Agent": "Stripe/1.0"
                },
                body: "{}"
            }
        ),
        404
    )
    const { message, line, facts } = logged(warned)
    expect(message).toBe("A request missed that looks meant for the app")
    expect(line).not.toContain("hidden")
    expect(facts).toEqual({
        method: "POST",
        host: "example.com",
        path: "/webhooks/stripe",
        query: "?key=[secret]&email=ada%40example.com&card%5Bcvc%5D=[secret]",
        ip: "203.0.113.7",
        user_agent: "Stripe/1.0",
        content_type: "application/json",
        size: 2,
        signed_with: ["stripe-signature"],
        status: 404,
        because: ["signed", "json"]
    })
})

test("a miss that's neither a probe nor meant for the app is information", () => {
    const informed = vi.spyOn(console, "info").mockImplementation(() => {})
    logMiss(
        new Request("https://example.com/old-page", {
            headers: {
                Referer:
                    "https://elsewhere.com/post?token=hidden&a=1&user%5Btoken%5D=hidden&user%255Bpin%255D=hidden"
            }
        }),
        404
    )
    const { message, facts } = logged(informed)
    expect(message).toBe("A request missed")
    expect(facts).toEqual({
        method: "GET",
        host: "example.com",
        path: "/old-page",
        referrer:
            "https://elsewhere.com/post?token=[secret]&a=1&user%5Btoken%5D=[secret]&user%255Bpin%255D=[secret]",
        status: 404
    })
})

test("a scanner's probe isn't logged", () => {
    const informed = vi.spyOn(console, "info").mockImplementation(() => {})
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {})
    logMiss(new Request("https://example.com/wp-login.php"), 404)
    expect(informed).not.toHaveBeenCalled()
    expect(warned).not.toHaveBeenCalled()
})

test("a request that failed is an error, whatever it was", () => {
    const errored = vi.spyOn(console, "error").mockImplementation(() => {})
    logFailure(new Request("https://example.com/wp-login.php"), 502)
    const { message, facts } = logged(errored)
    expect(message).toBe("A request failed")
    expect(facts).toEqual({
        method: "GET",
        host: "example.com",
        path: "/wp-login.php",
        status: 502
    })
})
