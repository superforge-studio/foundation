import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

// Notifications in a browser, on a browser of the test's own: what each
// state reads as, turning them on with the server's key and handing the
// server the subscription, turning them off, a test, and where a clicked
// notification takes the admin. The API is the test's too, so nothing
// here reaches a server.

const api = vi.hoisted(() => ({
    key: vi.fn(),
    keep: vi.fn(),
    forget: vi.fn(),
    test: vi.fn()
}))

vi.mock("@/backend/client", () => ({
    client: {
        api: {
            push: {
                key: { $get: api.key },
                subscription: { $put: api.keep, $delete: api.forget },
                test: { $post: api.test }
            }
        }
    }
}))

// The server's public key, as it answers it, and as the bytes a browser
// subscribes with
const KEY_BYTES = new Uint8Array(65).fill(4)
const KEY = Buffer.from(KEY_BYTES).toString("base64url")
const OTHER_KEY_BYTES = new Uint8Array(65).fill(7)

const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
const CHROME =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"

type FakeSubscription = {
    endpoint: string
    options: { applicationServerKey: ArrayBuffer }
    toJSON: () => { keys: { p256dh: string; auth: string } }
    unsubscribe: ReturnType<typeof vi.fn>
}

// A subscription with a push service, made with `key`
function subscriptionFor(
    browser: Browser,
    name: string,
    key: Uint8Array
): FakeSubscription {
    const subscription: FakeSubscription = {
        endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
        options: { applicationServerKey: key.slice().buffer },
        toJSON: () => ({
            keys: { p256dh: `${name}-p256dh`, auth: `${name}-auth` }
        }),
        unsubscribe: vi.fn(async () => {
            if (browser.subscribed === subscription) {
                browser.subscribed = null
            }
            return true
        })
    }
    return subscription
}

type Browser = {
    subscribed: FakeSubscription | null
    registration: {
        pushManager: {
            getSubscription: ReturnType<typeof vi.fn>
            subscribe: ReturnType<typeof vi.fn>
        }
    }
    asked: ReturnType<typeof vi.fn>
}

// A browser that can show notifications unless it says, as `user_agent`,
// whose person answers the browser's question with `answer`
function browser(
    options: {
        permission?: NotificationPermission
        answer?: NotificationPermission
        user_agent?: string
        push?: boolean
        installed?: boolean
    } = {}
): Browser {
    const permission = { current: options.permission ?? "default" }
    const made: Browser = {
        subscribed: null,
        registration: {
            pushManager: {
                getSubscription: vi.fn(async () => made.subscribed),
                subscribe: vi.fn(
                    async (subscribing: {
                        applicationServerKey: Uint8Array
                    }) => {
                        made.subscribed = subscriptionFor(
                            made,
                            "new",
                            subscribing.applicationServerKey
                        )
                        return made.subscribed
                    }
                )
            }
        },
        asked: vi.fn(async () => {
            permission.current = options.answer ?? "granted"
            return permission.current
        })
    }
    const notification = {
        get permission() {
            return permission.current
        },
        requestPermission: made.asked
    }
    const can_push = options.push ?? true
    vi.stubGlobal("navigator", {
        userAgent: options.user_agent ?? CHROME,
        maxTouchPoints: 0,
        ...(can_push && {
            serviceWorker: {
                register: vi.fn(async () => made.registration),
                ready: Promise.resolve(made.registration),
                getRegistration: vi.fn(async () => made.registration)
            }
        })
    })
    vi.stubGlobal("window", {
        ...(can_push && { PushManager: class {}, Notification: notification }),
        matchMedia: () => ({ matches: options.installed ?? false })
    })
    vi.stubGlobal("Notification", notification)
    return made
}

function answered(status: number, body: unknown = {}) {
    return { ok: status < 300, status, json: async () => body }
}

// The functions afresh, so the service worker each registers is its
// test's browser's
async function push() {
    vi.resetModules()
    return await import("../push")
}

beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    api.key.mockResolvedValue(answered(200, { public_key: KEY }))
    api.keep.mockResolvedValue(answered(200, { on: true }))
    api.forget.mockResolvedValue(answered(200, { off: true }))
    api.test.mockResolvedValue(answered(200, { sent: true }))
})

afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    for (const call of Object.values(api)) {
        call.mockReset()
    }
})

describe("where they stand", () => {
    test("a browser that can't show them", async () => {
        browser({ push: false })
        expect(await (await push()).pushState()).toBe("unsupported")
    })

    test("an iPhone in Safari, until the app's on its Home Screen", async () => {
        browser({ push: false, user_agent: IPHONE })
        expect(await (await push()).pushState()).toBe("install-first")

        // Opened from the Home Screen, an iPhone before iOS 16.4 still
        // can't, and there's no more to add
        browser({ push: false, user_agent: IPHONE, installed: true })
        expect(await (await push()).pushState()).toBe("unsupported")

        browser({ user_agent: IPHONE, installed: true })
        expect(await (await push()).pushState()).toBe("off")
    })

    test("blocked, off until asked, off with no subscription, and on", async () => {
        browser({ permission: "denied" })
        expect(await (await push()).pushState()).toBe("blocked")

        browser({ permission: "default" })
        expect(await (await push()).pushState()).toBe("off")

        const granted = browser({ permission: "granted" })
        const { pushState } = await push()
        expect(await pushState()).toBe("off")
        granted.subscribed = subscriptionFor(granted, "laptop", KEY_BYTES)
        expect(await pushState()).toBe("on")
    })
})

describe("turning them on", () => {
    test("asks, subscribes with the server's key, and hands the server the subscription", async () => {
        const made = browser()
        const { turnOnPush, pushState } = await push()

        expect(await turnOnPush()).toEqual({ ok: true, data: null })

        expect(made.asked).toHaveBeenCalledOnce()
        expect(made.registration.pushManager.subscribe).toHaveBeenCalledWith({
            userVisibleOnly: true,
            applicationServerKey: KEY_BYTES
        })
        expect(api.keep).toHaveBeenCalledWith({
            json: {
                endpoint: "https://fcm.googleapis.com/fcm/send/new",
                keys: { p256dh: "new-p256dh", auth: "new-auth" }
            }
        })
        expect(await pushState()).toBe("on")
    })

    test("says so when the person said no, or closed the question", async () => {
        browser({ answer: "denied" })
        expect(await (await push()).turnOnPush()).toEqual({
            ok: false,
            error: "blocked"
        })

        browser({ answer: "default" })
        expect(await (await push()).turnOnPush()).toEqual({
            ok: false,
            error: "declined"
        })
        expect(api.keep).not.toHaveBeenCalled()
    })

    test("isn't on when the server didn't keep it, here either", async () => {
        browser()
        api.keep.mockResolvedValue(answered(400))
        const { turnOnPush, pushState } = await push()

        expect(await turnOnPush()).toEqual({
            ok: false,
            error: "unavailable"
        })
        expect(await pushState()).toBe("off")
    })

    test("keeps a subscription made with the server's key, and makes one made with another again", async () => {
        const same = browser({ permission: "granted" })
        const kept = subscriptionFor(same, "laptop", KEY_BYTES)
        same.subscribed = kept
        await (await push()).turnOnPush()
        expect(same.registration.pushManager.subscribe).not.toHaveBeenCalled()
        expect(kept.unsubscribe).not.toHaveBeenCalled()

        const other = browser({ permission: "granted" })
        const old = subscriptionFor(other, "laptop", OTHER_KEY_BYTES)
        other.subscribed = old
        await (await push()).turnOnPush()
        expect(old.unsubscribe).toHaveBeenCalledOnce()
        expect(other.registration.pushManager.subscribe).toHaveBeenCalledOnce()
    })

    test("kept in step as the admin opens, only while they're on", async () => {
        browser({ permission: "granted" })
        await (await push()).keepPushCurrent()
        expect(api.keep).not.toHaveBeenCalled()

        const on = browser({ permission: "granted" })
        on.subscribed = subscriptionFor(on, "laptop", KEY_BYTES)
        await (await push()).keepPushCurrent()
        expect(api.keep).toHaveBeenCalledWith({
            json: {
                endpoint: "https://fcm.googleapis.com/fcm/send/laptop",
                keys: { p256dh: "laptop-p256dh", auth: "laptop-auth" }
            }
        })
    })
})

describe("turning them off", () => {
    test("the server forgets this browser, then its push service does", async () => {
        const made = browser({ permission: "granted" })
        const laptop = subscriptionFor(made, "laptop", KEY_BYTES)
        made.subscribed = laptop

        await (await push()).turnOffPush()

        expect(api.forget).toHaveBeenCalledWith({
            json: { endpoint: "https://fcm.googleapis.com/fcm/send/laptop" }
        })
        expect(laptop.unsubscribe).toHaveBeenCalledOnce()
    })

    test("off in the browser even when the server can't be told, and never throws", async () => {
        const made = browser({ permission: "granted" })
        const laptop = subscriptionFor(made, "laptop", KEY_BYTES)
        made.subscribed = laptop
        api.forget.mockRejectedValue(new TypeError("Failed to fetch"))

        await expect((await push()).turnOffPush()).resolves.toBeUndefined()
        expect(laptop.unsubscribe).toHaveBeenCalledOnce()
    })

    test("with nothing on, asks nothing of the server", async () => {
        browser({ permission: "granted" })
        await (await push()).turnOffPush()

        browser({ push: false })
        await (await push()).turnOffPush()

        expect(api.forget).not.toHaveBeenCalled()
    })
})

describe("a test notification", () => {
    test("goes to this browser, and says why when it didn't", async () => {
        const made = browser({ permission: "granted" })
        made.subscribed = subscriptionFor(made, "laptop", KEY_BYTES)
        const { sendTestPush } = await push()

        expect(await sendTestPush()).toEqual({ ok: true, data: null })
        expect(api.test).toHaveBeenCalledWith({
            json: { endpoint: "https://fcm.googleapis.com/fcm/send/laptop" }
        })

        api.test.mockResolvedValue(answered(404))
        expect(await sendTestPush()).toEqual({ ok: false, error: "off" })
        api.test.mockResolvedValue(answered(502))
        expect(await sendTestPush()).toEqual({ ok: false, error: "failed" })
        api.test.mockRejectedValue(new TypeError("Failed to fetch"))
        expect(await sendTestPush()).toEqual({ ok: false, error: "failed" })
    })

    test("unsubscribes a browser its push service dropped, so it reads as off", async () => {
        const made = browser({ permission: "granted" })
        made.subscribed = subscriptionFor(made, "laptop", KEY_BYTES)
        api.test.mockResolvedValue(answered(410))
        const { sendTestPush, pushState } = await push()

        expect(await sendTestPush()).toEqual({ ok: false, error: "gone" })
        expect(await pushState()).toBe("off")
        expect(await sendTestPush()).toEqual({ ok: false, error: "off" })
    })
})

describe("a clicked notification", () => {
    const ORIGIN = "https://acme-plumbing.com"

    test("takes the admin where it points, only on this site", async () => {
        const { openedAt } = await push()

        expect(
            openedAt(
                { type: "open", url: `${ORIGIN}/admin/orders/1?tab=notes#top` },
                ORIGIN
            )
        ).toBe("/admin/orders/1?tab=notes#top")
        expect(openedAt({ type: "open", url: "/admin/account" }, ORIGIN)).toBe(
            "/admin/account"
        )
        for (const message of [
            { type: "open", url: "https://example.com/admin" },
            { type: "open", url: "//example.com/admin" },
            { type: "open", url: 42 },
            { type: "close", url: "/admin" },
            "open",
            null
        ]) {
            expect(openedAt(message, ORIGIN)).toBeNull()
        }
    })
})

test("the admin answers the service worker only when it asks what's in front", async () => {
    const { answerInFront } = await push()
    const port = { postMessage: vi.fn() }

    for (const data of [{ type: "open", url: "/admin" }, "in-front", null]) {
        answerInFront({ data, ports: [port] })
    }
    expect(port.postMessage).not.toHaveBeenCalled()
    answerInFront({ data: { type: "in-front" }, ports: [port] })
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(true)
})

test("the server's key reads as the bytes it was made from", async () => {
    const { keyBytes } = await push()

    expect(keyBytes(KEY)).toEqual(KEY_BYTES)
    // Written with padding, or without, the same
    const padded = Buffer.from(KEY_BYTES.slice(0, 32)).toString("base64")
    expect(keyBytes(padded)).toEqual(KEY_BYTES.slice(0, 32))
})
