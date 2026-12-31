import { afterEach, expect, it, vi } from "vitest"

// The page's router waits for testing mode (visitors/exclude.ts), so
// nothing of the page's runs before its browser is marked, or at all when
// it can't be, and only reloads on a Vite chunk error while someone is
// actually navigating to another page, never on a hover preload.

type StubRouter = {
    state: {
        status: "idle" | "pending"
        location: { pathname: string }
        resolvedLocation?: { pathname: string }
    }
}

const { startTestingMode, createRouter } = vi.hoisted(() => ({
    startTestingMode: vi.fn<() => Promise<void>>(),
    createRouter: vi.fn(
        (): StubRouter => ({
            state: {
                status: "idle",
                location: { pathname: "/admin/settings" },
                resolvedLocation: { pathname: "/admin/settings" }
            }
        })
    )
}))
vi.mock("../visitors/exclude", () => ({ startTestingMode }))
vi.mock("../routeTree.gen", () => ({ routeTree: {} }))
vi.mock("../components/states/not-found", () => ({ NotFound: () => null }))
vi.mock("@tanstack/react-router", () => ({ createRouter }))

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
})

// A realistic browser window for getRouter(), so copies whose getRouter()
// reads window.location (pathname, search, hash) or history don't crash on
// a bare stub.
function stubBrowser(pathname = "/admin/settings") {
    const reload = vi.fn()
    const url = new URL(pathname, "http://localhost:3000")
    const target = Object.assign(new EventTarget(), {
        location: {
            href: url.href,
            origin: url.origin,
            protocol: url.protocol,
            host: url.host,
            hostname: url.hostname,
            port: url.port,
            pathname: url.pathname,
            search: url.search,
            hash: url.hash,
            assign: vi.fn(),
            replace: vi.fn(),
            reload
        },
        history: {
            replaceState: vi.fn(),
            pushState: vi.fn()
        }
    })
    vi.stubGlobal("window", target)
    vi.stubGlobal("navigator", {
        userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
        onLine: true
    })
    return { target, reload }
}

it("makes no router until testing mode has started", async () => {
    stubBrowser()
    let start = () => {}
    startTestingMode.mockReturnValue(
        new Promise((resolve) => {
            start = resolve
        })
    )
    const { getRouter } = await import("../router")
    const router = getRouter()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(startTestingMode).toHaveBeenCalledOnce()
    expect(createRouter).not.toHaveBeenCalled()
    start()
    expect(await router).toMatchObject({ state: { status: "idle" } })
})

it("never asks on the server, where the pages are prerendered", async () => {
    const { getRouter } = await import("../router")
    expect(await getRouter()).toMatchObject({ state: { status: "idle" } })
    expect(startTestingMode).not.toHaveBeenCalled()
})

it("never reloads the page when a background hover preload fails", async () => {
    const { target, reload } = stubBrowser("/admin/settings")
    vi.spyOn(performance, "now").mockReturnValue(30_000)
    startTestingMode.mockResolvedValue(undefined)

    const { getRouter } = await import("../router")
    await getRouter()

    // Idle on /admin/settings while hovering a link triggers a preload error
    const event = new Event("vite:preloadError", { cancelable: true })
    target.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(reload).not.toHaveBeenCalled()
})

it("reloads into the new build when a chunk fails while actually opening another page", async () => {
    const { target, reload } = stubBrowser("/admin/account")
    vi.spyOn(performance, "now").mockReturnValue(30_000)
    startTestingMode.mockResolvedValue(undefined)

    const stub: StubRouter = {
        state: {
            status: "pending",
            location: { pathname: "/admin/account" },
            resolvedLocation: { pathname: "/admin/settings" }
        }
    }
    createRouter.mockReturnValueOnce(stub)

    const { getRouter } = await import("../router")
    await getRouter()

    const event = new Event("vite:preloadError", { cancelable: true })
    target.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(reload).toHaveBeenCalledOnce()
})

it("never reloads on a same-page change, while offline, while saving, or right after load", async () => {
    const { shouldReloadOnPreloadError } = await import("../router")
    const navigating: StubRouter = {
        state: {
            status: "pending",
            location: { pathname: "/admin/account" },
            resolvedLocation: { pathname: "/admin/settings" }
        }
    }
    // Same pathname (e.g. search-param change on the current page)
    expect(
        shouldReloadOnPreloadError({
            router: {
                state: {
                    status: "pending",
                    location: { pathname: "/admin/settings" },
                    resolvedLocation: { pathname: "/admin/settings" }
                }
            },
            mutating: false,
            online: true,
            elapsed_ms: 30_000
        })
    ).toBe(false)
    // Offline
    expect(
        shouldReloadOnPreloadError({
            router: navigating,
            mutating: false,
            online: false,
            elapsed_ms: 30_000
        })
    ).toBe(false)
    // Save in flight
    expect(
        shouldReloadOnPreloadError({
            router: navigating,
            mutating: true,
            online: true,
            elapsed_ms: 30_000
        })
    ).toBe(false)
    // Right after page load (prevents reload loops)
    expect(
        shouldReloadOnPreloadError({
            router: navigating,
            mutating: false,
            online: true,
            elapsed_ms: 5_000
        })
    ).toBe(false)
    // Genuine navigation to another page
    expect(
        shouldReloadOnPreloadError({
            router: navigating,
            mutating: false,
            online: true,
            elapsed_ms: 30_000
        })
    ).toBe(true)
})
