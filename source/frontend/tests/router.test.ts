import { afterEach, expect, it, vi } from "vitest"

// The page's router waits for testing mode (visitors/exclude.ts), so
// nothing of the page's runs before its browser is marked, or at all when
// it can't be, and only reloads on a Vite chunk error while someone is
// actually navigating to another page, never on a hover preload.

type StubRoute = {
    options: {
        component?: unknown
    }
}

type StubRouter = {
    state: {
        status: "idle" | "pending"
        location: { pathname: string }
        resolvedLocation?: { pathname: string }
    }
    routesById?: Record<string, StubRoute>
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
vi.mock("@tanstack/react-router", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("@tanstack/react-router")>()
    return {
        ...actual,
        createRouter
    }
})

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
})

// A realistic browser window for getRouter(), so copies whose getRouter()
// reads window.location (pathname, search, hash) or history don't crash on
// a bare stub.
function stubBrowser(pathname = "/admin/settings", online = true) {
    const reload = vi.fn()
    const url = new URL(pathname, "http://localhost:3000")
    const storage = new Map<string, string>()
    const session_storage = {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
            storage.set(key, value)
        },
        removeItem: (key: string) => {
            storage.delete(key)
        },
        clear: () => storage.clear()
    }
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
        },
        sessionStorage: session_storage
    })
    const navigator_stub = {
        userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
        onLine: online
    }
    vi.stubGlobal("window", target)
    vi.stubGlobal("navigator", navigator_stub)
    vi.stubGlobal("sessionStorage", session_storage)
    return { target, reload, navigator: navigator_stub }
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

function LoadedSettings() {
    return "Settings"
}

function preloadOf(component: unknown) {
    if (
        typeof component !== "function" ||
        !("preload" in component) ||
        typeof component.preload !== "function"
    ) {
        throw new Error("Expected preloadable route component")
    }
    return component.preload
}

// Simulates Vite's production __vitePreload: dispatches cancelable
// vite:preloadError, re-throws when not prevented, and resolves undefined
// when prevented (which matches Vite's buildImportAnalysisPlugin).
function simulatePreloadError(
    target: EventTarget,
    on_event?: (event: Event) => void
) {
    const error = new TypeError(
        "Failed to fetch dynamically imported module: https://app.example.com/assets/settings-old.js"
    )
    const event = new Event("vite:preloadError", { cancelable: true })
    target.dispatchEvent(event)
    on_event?.(event)
    if (!event.defaultPrevented) {
        throw error
    }
}

it("throws to the error component instead of reloading when a lazy route fails offline, then loads once online", async () => {
    const { lazyRouteComponent } = await import("@tanstack/react-router")
    const { target, reload, navigator } = stubBrowser("/admin", false)
    vi.spyOn(performance, "now").mockReturnValue(30_000)
    startTestingMode.mockResolvedValue(undefined)

    let offline = true
    const importer = vi.fn(async () => {
        if (offline) {
            simulatePreloadError(target)
            return {}
        } else {
            return { component: LoadedSettings }
        }
    })
    const settings_route: StubRoute = {
        options: { component: lazyRouteComponent(importer, "component") }
    }
    const stub: StubRouter = {
        state: {
            status: "pending",
            location: { pathname: "/admin/settings" },
            resolvedLocation: { pathname: "/admin" }
        },
        routesById: { "/admin/settings": settings_route }
    }
    createRouter.mockReturnValueOnce(stub)

    const { getRouter } = await import("../router")
    await getRouter()

    // Preload fails while offline: no reload
    await preloadOf(settings_route.options.component)()
    expect(reload).not.toHaveBeenCalled()

    // Rendering throws to the route error boundary instead of calling reload()
    const guarded = settings_route.options.component
    if (typeof guarded !== "function") {
        throw new Error("Expected guarded route component")
    }
    expect(() => guarded({})).toThrow("This page couldn't load.")
    expect(reload).not.toHaveBeenCalled()

    // Once online, preloading succeeds and clears .preload
    offline = false
    navigator.onLine = true
    await preloadOf(settings_route.options.component)()
    expect(reload).not.toHaveBeenCalled()
    expect("preload" in guarded ? guarded.preload : undefined).toBeUndefined()
})

it("reloads once into the new build on a real deploy even after a failed hover preload", async () => {
    const { lazyRouteComponent } = await import("@tanstack/react-router")
    const { target, reload } = stubBrowser("/admin", true)
    vi.spyOn(performance, "now").mockReturnValue(30_000)
    startTestingMode.mockResolvedValue(undefined)

    const preload_event: { current: Event | null } = { current: null }
    const importer = vi.fn(async () => {
        simulatePreloadError(target, (event) => {
            preload_event.current = event
        })
        // Vite resolves undefined when vite:preloadError is prevented, so
        // reading the named export throws after lazyRouteComponent clears .preload
        return {
            get component(): typeof LoadedSettings {
                throw new TypeError(
                    "Cannot read properties of undefined (reading 'component')"
                )
            }
        }
    })
    const settings_route: StubRoute = {
        options: { component: lazyRouteComponent(importer, "component") }
    }
    const stub: StubRouter = {
        state: {
            status: "idle",
            location: { pathname: "/admin" },
            resolvedLocation: { pathname: "/admin" }
        },
        routesById: { "/admin/settings": settings_route }
    }
    createRouter.mockReturnValueOnce(stub)

    const { getRouter } = await import("../router")
    await getRouter()

    // Hover preload while idle does not reload
    await preloadOf(settings_route.options.component)()
    expect(preload_event.current?.defaultPrevented).toBe(false)
    expect(reload).not.toHaveBeenCalled()

    // Actually navigating to /admin/settings reloads once into the new build
    stub.state = {
        status: "pending",
        location: { pathname: "/admin/settings" },
        resolvedLocation: { pathname: "/admin" }
    }
    await preloadOf(settings_route.options.component)()
    expect(preload_event.current?.defaultPrevented).toBe(true)
    expect(reload).toHaveBeenCalledOnce()

    // Rendering while the document is reloading suspends instead of flashing
    // the error component
    const guarded = settings_route.options.component
    if (typeof guarded !== "function") {
        throw new Error("Expected guarded route component")
    }
    let thrown: unknown = null
    try {
        guarded({})
    } catch (caught) {
        thrown = caught
    }
    expect(thrown).toBeInstanceOf(Promise)
    expect(reload).toHaveBeenCalledOnce()
})

it("Retry stays put while offline and reloads once online", async () => {
    const { reload, navigator } = stubBrowser("/admin/settings", false)
    const { retryPageLoad } = await import("../components/states/load-error")

    retryPageLoad()
    expect(reload).not.toHaveBeenCalled()

    navigator.onLine = true
    retryPageLoad()
    expect(reload).toHaveBeenCalledOnce()
})
