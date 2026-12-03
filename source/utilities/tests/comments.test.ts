import { expect, test } from "vitest"
import { pageQuery, tokenShaped } from "@/utilities/schemas/comments"

// A page's query as a comment keeps it: everything that says which record
// was open, and no parameter that carries a credential

test("keeps every parameter, as the address has it and in its order", () => {
    expect(pageQuery("?contact=0b6f2c1e-7d3a-4c55-9e21-5a8f0d4b7c93")).toBe(
        "?contact=0b6f2c1e-7d3a-4c55-9e21-5a8f0d4b7c93"
    )
    expect(pageQuery("?tab=notes&q=caf%C3%A9+au+lait&page=2&empty=&flag")).toBe(
        "?tab=notes&q=caf%C3%A9+au+lait&page=2&empty=&flag"
    )
    expect(pageQuery("?author=jess&sort=newest")).toBe(
        "?author=jess&sort=newest"
    )
})

test("a page with no query, or nothing left of one, has none", () => {
    expect(pageQuery("")).toBeNull()
    expect(pageQuery("?")).toBeNull()
    expect(pageQuery("?&&")).toBeNull()
    expect(pageQuery("?token=abc")).toBeNull()
})

test("leaves out a parameter whose name says it carries a credential", () => {
    for (const name of [
        "token",
        "access_token",
        "id_token",
        "apiKey",
        "api-key",
        "key",
        "code",
        "oobCode",
        "code_verifier",
        "secret",
        "client_secret",
        "password",
        "session",
        "sessionId",
        "sig",
        "X-Amz-Signature",
        "otp",
        "nonce",
        "jwt",
        "auth",
        "Authorization",
        "ticket",
        "pin",
        "c",
        "C",
        "access%5Ftoken"
    ]) {
        expect(pageQuery(`?contact=7&${name}=abc&tab=notes`)).toBe(
            "?contact=7&tab=notes"
        )
    }
})

test("leaves out a value shaped like a credential, whatever its name", () => {
    const api_token = "api_Q2x8Zr4LmN7pV1sT6yW3bK9dF5hJ0gC8eR2uA4iO6qX"
    const jwt =
        "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEyMyJ9.c2lnbmF0dXJlX2hlcmU"
    expect(pageQuery(`?contact=7&from=${api_token}`)).toBe("?contact=7")
    expect(pageQuery(`?contact=7&from=${jwt}`)).toBe("?contact=7")
})

test("an ID, a slug or a word isn't shaped like a credential", () => {
    expect(tokenShaped("0b6f2c1e-7d3a-4c55-9e21-5a8f0d4b7c93")).toBe(false)
    expect(tokenShaped("a-very-long-blog-post-about-ceramic-coating")).toBe(
        false
    )
    expect(tokenShaped("Ceramic")).toBe(false)
    expect(tokenShaped("api_Q2x8Zr4LmN7pV1sT6yW3bK9dF5hJ0gC8eR2uA4iO6qX")).toBe(
        true
    )
})

test("a query longer than Infra takes, or not as an address says it, is left out", () => {
    expect(pageQuery(`?q=${"a".repeat(2048)}`)).toBeNull()
    expect(pageQuery(`?q=${"a".repeat(2000)}`)).toBe(`?q=${"a".repeat(2000)}`)
    expect(pageQuery("?q=a#top")).toBeNull()
    expect(pageQuery("?q=a b")).toBeNull()
    expect(pageQuery("?q=café")).toBeNull()
    expect(pageQuery("?q=a\u0000")).toBeNull()
})

test("a broken escape is read as it is", () => {
    expect(pageQuery("?q=100%&tab=notes")).toBe("?q=100%&tab=notes")
    expect(pageQuery("?to%ken=abc")).toBe("?to%ken=abc")
})
