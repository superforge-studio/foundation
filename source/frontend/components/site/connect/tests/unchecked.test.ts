import { type ComponentProps, createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"
import { ConnectedApp } from "@/frontend/components/dashboard/connections"
import { UncheckedDenied, UncheckedStep } from "../unchecked"

// What the Allow page and the Connected list say of an app Infra hasn't
// checked, drawn as the server draws it

type Asked = ComponentProps<typeof UncheckedStep>

function drawn(props: Partial<Asked> = {}) {
    return renderToStaticMarkup(
        createElement(UncheckedStep, {
            request: {
                client_name: "Meeting Notes",
                client_host: "notes.example.net",
                scopes: ["read", "act"]
            },
            email: "ada@example.com",
            may_make_login_links: true,
            pending: false,
            step: "read",
            onStep: () => {},
            onAllow: () => {},
            onDeny: () => {},
            ...props
        })
    )
}

// What a page's buttons say, in order
function buttons(html: string) {
    return [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(
        ([, label]) => label
    )
}

test("the warning comes before every button, on both steps", () => {
    for (const step of ["read", "act"] as const) {
        const html = drawn({ step })
        expect(html).toContain("We haven&#x27;t checked this app")
        expect(html.indexOf("We haven&#x27;t checked this app")).toBeLessThan(
            html.indexOf("<button")
        )
    }
    expect(drawn()).toContain("Only continue if you started this yourself.")
})

test("reading only is the main button, and nothing there lets it act", () => {
    expect(buttons(drawn())).toEqual([
        "Allow reading only",
        "Don&#x27;t allow",
        "Let it change things too…"
    ])
    expect(drawn()).not.toContain("Let it change things as me")
})

test("no button that lets it in can be pressed as a step appears", () => {
    for (const step of ["read", "act"] as const) {
        const html = drawn({ step })
        for (const label of [
            "Allow reading only",
            "Let it change things as me"
        ]) {
            for (const [button] of html.matchAll(
                /<button[^>]*>.*?<\/button>/g
            )) {
                if (button.includes(label)) {
                    expect(button).toMatch(/ disabled=""/)
                }
            }
        }
    }
})

test("an app on this computer says never to send the address on, and one with no address says not to allow it", () => {
    const at = (client_host: string) =>
        drawn({
            request: {
                client_name: "Codex",
                client_host,
                scopes: ["read", "act"]
            }
        })
    expect(at("localhost:53111")).toContain("never send its address to anyone")
    expect(at("notes.example.net")).not.toContain("never send its address")
    expect(at("")).toContain("We can&#x27;t tell, so don&#x27;t allow it")
})

test("the second step says what it could do, and lets it act last", () => {
    const html = drawn({ step: "act" })
    expect(html).toContain("add, change and delete whatever you can")
    expect(html).toContain("make a login link for someone on the team")
    expect(buttons(html)).toEqual([
        "Allow reading only",
        "Go back",
        "Let it change things as me"
    ])
})

test("someone who can't make a login link isn't told it could", () => {
    expect(drawn({ step: "act", may_make_login_links: false })).not.toContain(
        "login link"
    )
})

test("an app that asked only to act can't be let read, and still takes the second step", () => {
    const request: Asked["request"] = {
        client_name: "Meeting Notes",
        client_host: "notes.example.net",
        scopes: ["act"]
    }
    expect(buttons(drawn({ request }))).toEqual([
        "Don&#x27;t allow",
        "See what it could change"
    ])
    expect(buttons(drawn({ request, step: "act" }))).toEqual([
        "Don&#x27;t allow",
        "Go back",
        "Let it change things as me"
    ])
})

test("an app that asked only to read is never offered more", () => {
    const request: Asked["request"] = {
        client_name: "Meeting Notes",
        client_host: "notes.example.net",
        scopes: ["read"]
    }
    expect(buttons(drawn({ request }))).toEqual([
        "Allow reading only",
        "Don&#x27;t allow"
    ])
})

test("its name is what it calls itself, as plain text, never in a heading", () => {
    const html = drawn({
        request: {
            client_name: "<b>Claude</b>",
            client_host: "notes.example.net",
            scopes: ["read"]
        }
    })
    expect(html).toContain("It calls itself")
    expect(html).toContain("“<bdi>&lt;b&gt;Claude&lt;/b&gt;</bdi>”")
    expect(html).not.toContain("<b>Claude")
    expect(/<h1[^>]*>(.*?)<\/h1>/.exec(html)?.[1]).not.toContain("Claude")
})

test("the whole host shows, however long, with nothing to cut it off", () => {
    const client_host = `claude.ai.${"login-".repeat(9)}x.${"secure-".repeat(8)}y.example.net`
    for (const step of ["read", "act"] as const) {
        const html = drawn({
            step,
            request: { client_name: "Notes", client_host, scopes: ["act"] }
        })
        expect(html).toContain(client_host)
        expect(html).not.toMatch(/truncate|line-clamp|text-ellipsis/)
    }
})

test("an app on this computer is said to be one, and a site named like it isn't", () => {
    const at = (client_host: string) =>
        drawn({
            request: { client_name: "Notes", client_host, scopes: ["read"] }
        })
    expect(at("localhost:53111")).toContain("An app on this computer")
    expect(at("localhost:53111")).toContain("localhost:53111")
    expect(at("localhost.example.net")).not.toContain("on this computer")
})

test("once it's declined, the page offers no way to the app's site", () => {
    const html = renderToStaticMarkup(createElement(UncheckedDenied))
    expect(html).toContain("You didn&#x27;t let it in")
    expect(html).not.toContain("href")
})

test("the Connected list marks an unchecked app with its host, and leaves a checked one as it was", () => {
    const listed = (
        connection: ComponentProps<typeof ConnectedApp>["connection"]
    ) => renderToStaticMarkup(createElement(ConnectedApp, { connection }))
    expect(
        listed({
            client_name: "Claude",
            client_checked: true,
            client_host: "claude.ai",
            scopes: ["read"]
        })
    ).toBe('<span class="text-sm">Claude, reading only</span>')

    const stranger = listed({
        client_name: "Claude",
        client_checked: false,
        client_host: "notes.example.net",
        scopes: ["read", "act"]
    })
    expect(stranger).toContain("“<bdi>Claude</bdi>”")
    expect(stranger).toContain("Not checked by us.")
    expect(stranger).toContain("notes.example.net")
})
