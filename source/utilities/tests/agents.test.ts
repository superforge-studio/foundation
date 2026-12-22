import { expect, test } from "vitest"
import { isOnThisComputer, uncheckedChoices } from "../schemas/agents"

// What someone may allow an app Infra hasn't checked, and where its access
// goes

test("reading and changing things are separate choices, and only the second says it was made", () => {
    expect(uncheckedChoices(["read", "act"])).toEqual({
        read: { scopes: ["read"] },
        act: { scopes: ["read", "act"], act_confirmed: true }
    })
})

test("an app that asked only for one is offered only that", () => {
    expect(uncheckedChoices(["read"])).toEqual({
        read: { scopes: ["read"] },
        act: null
    })
    expect(uncheckedChoices(["act"])).toEqual({
        read: null,
        act: { scopes: ["act"], act_confirmed: true }
    })
})

test.each(["localhost", "localhost:53111", "127.0.0.1:8080", "[::1]:8080"])(
    "%s is this computer",
    (host) => {
        expect(isOnThisComputer(host)).toBe(true)
    }
)

test.each([
    "localhost.example.com",
    "127.0.0.1.example.com",
    "example.com:53111",
    "localhost@example.com",
    "example.com/localhost",
    "localhost/example.com",
    "notlocalhost",
    ""
])("%s isn't", (host) => {
    expect(isOnThisComputer(host)).toBe(false)
})
