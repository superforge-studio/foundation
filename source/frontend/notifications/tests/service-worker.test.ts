import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runInNewContext } from "node:vm"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { answerInFront } from "../push"

// The service worker (public/service-worker.js), run as a browser runs
// it, in a worker of the test's own: what a push shows, and when it
// doesn't, the number on the app's icon, and where a click opens

const SCRIPT = readFileSync(
    join(import.meta.dirname, "../../../../public/service-worker.js"),
    "utf8"
)

const ORIGIN = "https://acme-plumbing.com"
const CHROME =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"
const SAFARI =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"

type Port = Pick<MessagePort, "postMessage">

type Window = {
    url: string
    focused: boolean
    focus: ReturnType<typeof vi.fn>
    postMessage: ReturnType<typeof vi.fn>
}

// A window opened at `path`, which a browser goes on calling its `url`
// though it's `showing` another page by now, moved to without loading
// again. The admin hears the worker as useAppNotifications() has it hear
function appWindow(path: string, focused = false, showing = path): Window {
    const admin = /^\/admin(?:[/?]|$)/.test(showing)
    return {
        url: `${ORIGIN}${path}`,
        focused,
        focus: vi.fn(async () => {}),
        postMessage: vi.fn((data: unknown, ports: Port[] = []) => {
            if (admin) {
                answerInFront({ data, ports })
            }
        })
    }
}

// What the worker told a window to open, as the admin hears it
function told(window: Window) {
    return window.postMessage.mock.calls.filter(
        ([data]) =>
            typeof data === "object" &&
            data !== null &&
            "type" in data &&
            data.type === "open"
    )
}

// A channel that hands over a message at once, so a page that answers
// always does before the worker stops waiting, which it does at once too
class Channel {
    port1: { onmessage: (() => void) | null; close: () => void } = {
        onmessage: null,
        close: () => {}
    }
    port2: Port = { postMessage: () => this.port1.onmessage?.() }
}

// The worker, in a browser of `user_agent`, with these windows open
function worker(user_agent: string, windows: Window[] = []) {
    const listeners = new Map<string, (event: unknown) => void>()
    const shown = vi.fn(async () => {})
    const opened = vi.fn(async () => null)
    const badge = { set: vi.fn(async () => {}), clear: vi.fn(async () => {}) }
    const self = {
        navigator: {
            userAgent: user_agent,
            setAppBadge: badge.set,
            clearAppBadge: badge.clear
        },
        location: { origin: ORIGIN },
        registration: { showNotification: shown },
        clients: {
            matchAll: vi.fn(async () => windows),
            openWindow: opened,
            claim: vi.fn(async () => {})
        },
        skipWaiting: vi.fn(),
        addEventListener: (type: string, listener: (event: unknown) => void) =>
            listeners.set(type, listener)
    }
    runInNewContext(SCRIPT, {
        self,
        URL,
        console,
        MessageChannel: Channel,
        setTimeout: (stop: () => void) => setTimeout(stop, 0),
        clearTimeout
    })

    // Fires an event, and waits for what it said to wait for
    async function fire(type: string, event: object) {
        let waiting: Promise<unknown> = Promise.resolve()
        listeners.get(type)?.({
            ...event,
            waitUntil: (promise: Promise<unknown>) => {
                waiting = promise
            }
        })
        await waiting
    }
    const push = (message: unknown) =>
        fire("push", {
            data:
                message === null
                    ? null
                    : {
                          json: () =>
                              typeof message === "string"
                                  ? JSON.parse(message)
                                  : message
                      }
        })
    const click = (url: unknown) => {
        const close = vi.fn()
        return fire("notificationclick", {
            notification: { data: { url }, close }
        }).then(() => close)
    }
    return { listeners, shown, opened, badge, push, click }
}

const MESSAGE = {
    title: "New order",
    body: "Ada booked a detail for Friday",
    url: "/admin/orders/1",
    tag: "order-1"
}

beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
})

describe("a push", () => {
    test("shows its message, by its tag, opening where it points", async () => {
        const sw = worker(CHROME)

        await sw.push(MESSAGE)

        expect(sw.shown).toHaveBeenCalledWith("New order", {
            body: "Ada booked a detail for Friday",
            tag: "order-1",
            renotify: true,
            icon: "/icon-192.png",
            data: { url: "/admin/orders/1" }
        })
    })

    test("without a tag, shows all the same, never asking to alert again", async () => {
        const sw = worker(CHROME)

        await sw.push({ ...MESSAGE, tag: "" })

        expect(sw.shown).toHaveBeenCalledWith(
            "New order",
            expect.objectContaining({ tag: undefined, renotify: false })
        )
    })

    test.each([
        ["/pricing", "/pricing"],
        ["/administrator", "/administrator"],
        ["/login?to=/admin", "/login?to=/admin"],
        ["/admin", "/"]
    ])(
        "shows in Chrome with a tab opened at %s in front, showing %s, and an admin tab behind",
        async (path, showing) => {
            const chrome = worker(CHROME, [
                appWindow(path, true, showing),
                appWindow("/admin/orders")
            ])
            await chrome.push(MESSAGE)
            expect(chrome.shown).toHaveBeenCalledOnce()
        }
    )

    test.each([
        ["/admin", "/admin"],
        ["/admin/orders?sort=newest", "/admin/orders?sort=newest"],
        ["/login", "/admin"]
    ])(
        "isn't shown with a tab opened at %s in front, showing %s, except in Safari, and a test always is",
        async (path, showing) => {
            const in_front = [appWindow(path, true, showing)]

            const chrome = worker(CHROME, in_front)
            await chrome.push(MESSAGE)
            expect(chrome.shown).not.toHaveBeenCalled()
            await chrome.push({ ...MESSAGE, tag: "test" })
            expect(chrome.shown).toHaveBeenCalledOnce()

            const safari = worker(SAFARI, in_front)
            await safari.push(MESSAGE)
            expect(safari.shown).toHaveBeenCalledOnce()

            // Open, but behind something else
            const behind = worker(CHROME, [appWindow(path, false, showing)])
            await behind.push(MESSAGE)
            expect(behind.shown).toHaveBeenCalledOnce()
        }
    )

    test("puts its number on the app's icon, clears it at 0, and leaves it without one", async () => {
        const sw = worker(CHROME)

        await sw.push({ ...MESSAGE, badge: 3 })
        expect(sw.badge.set).toHaveBeenCalledWith(3)
        await sw.push({ ...MESSAGE, badge: 0 })
        expect(sw.badge.clear).toHaveBeenCalledOnce()
        await sw.push(MESSAGE)
        expect(sw.badge.set).toHaveBeenCalledOnce()
        expect(sw.badge.clear).toHaveBeenCalledOnce()
    })

    test("that isn't a message shows nothing", async () => {
        const sw = worker(CHROME)

        await sw.push(null)
        await sw.push({ body: "No title" })
        await sw.push("not json {")

        expect(sw.shown).not.toHaveBeenCalled()
    })
})

describe("a click", () => {
    test("takes the admin's window there, brought forward, saying it was opened from a notification", async () => {
        const public_page = appWindow("/pricing")
        const admin = appWindow("/admin/account")
        const sw = worker(CHROME, [public_page, admin])

        const close = await sw.click("/admin/orders/1")

        expect(close).toHaveBeenCalledOnce()
        expect(admin.focus).toHaveBeenCalledOnce()
        expect(told(admin)).toEqual([
            [{ type: "open", url: `${ORIGIN}/admin/orders/1?from=push` }]
        ])
        expect(public_page.focus).not.toHaveBeenCalled()
        expect(told(public_page)).toEqual([])
        expect(sw.opened).not.toHaveBeenCalled()
    })

    test("takes a tab that logged in since it opened there, rather than opening another", async () => {
        const logged_in = appWindow("/login?to=/admin", false, "/admin")
        const sw = worker(CHROME, [appWindow("/pricing"), logged_in])

        await sw.click("/admin/orders/1")

        expect(logged_in.focus).toHaveBeenCalledOnce()
        expect(told(logged_in)).toEqual([
            [{ type: "open", url: `${ORIGIN}/admin/orders/1?from=push` }]
        ])
        expect(sw.opened).not.toHaveBeenCalled()
    })

    test("leaves a tab opened at the admin that's on a public page now where it is, and opens a window there", async () => {
        const moved_on = appWindow("/admin/orders", true, "/pricing")
        const sw = worker(CHROME, [moved_on])

        await sw.click("/admin/orders/1")

        expect(moved_on.focus).not.toHaveBeenCalled()
        expect(told(moved_on)).toEqual([])
        expect(sw.opened).toHaveBeenCalledExactlyOnceWith(
            `${ORIGIN}/admin/orders/1?from=push`
        )
    })

    test.each([
        ["no window", []],
        ["only public pages", ["/pricing", "/login"]]
    ])(
        "opens a window there when the admin isn't open: %s",
        async (_, paths) => {
            const windows = paths.map((path) => appWindow(path))
            const sw = worker(CHROME, windows)

            await sw.click("/admin/orders/1")

            expect(sw.opened).toHaveBeenCalledExactlyOnceWith(
                `${ORIGIN}/admin/orders/1?from=push`
            )
            for (const window of windows) {
                expect(window.focus).not.toHaveBeenCalled()
                expect(told(window)).toEqual([])
            }
        }
    )

    test("takes only one of two admin tabs there, the first to answer", async () => {
        const first = appWindow("/admin/account")
        const second = appWindow("/login", false, "/admin/orders")
        const sw = worker(CHROME, [first, second])

        await sw.click("/admin/orders/1")

        expect(first.focus).toHaveBeenCalledOnce()
        expect(told(first)).toHaveLength(1)
        expect(second.focus).not.toHaveBeenCalled()
        expect(told(second)).toEqual([])
        expect(sw.opened).not.toHaveBeenCalled()
    })

    test("in Safari too, the tab showing the admin is the one taken there", async () => {
        const logged_in = appWindow("/login", false, "/admin")
        const moved_on = appWindow("/admin", false, "/")
        const sw = worker(SAFARI, [moved_on, logged_in])

        await sw.click("/admin/orders/1")

        expect(logged_in.focus).toHaveBeenCalledOnce()
        expect(told(logged_in)).toHaveLength(1)
        expect(moved_on.focus).not.toHaveBeenCalled()
        expect(told(moved_on)).toEqual([])
        expect(sw.opened).not.toHaveBeenCalled()
    })

    test("keeps the address's own query beside `from`", async () => {
        const sw = worker(CHROME)
        await sw.click("/admin/inbox?contact=1&from=email")
        expect(sw.opened).toHaveBeenCalledWith(
            `${ORIGIN}/admin/inbox?contact=1&from=push`
        )
    })

    test("opens only this site: anywhere else, or nowhere, is the admin", async () => {
        for (const url of [
            "https://example.com/phish",
            "//example.com/phish",
            "http://[bad",
            undefined
        ]) {
            const sw = worker(CHROME)
            await sw.click(url)
            expect(sw.opened, String(url)).toHaveBeenCalledWith(
                `${ORIGIN}/admin?from=push`
            )
        }
    })
})
