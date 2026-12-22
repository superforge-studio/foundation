import { afterEach, expect, it, vi } from "vitest"

// The page's router waits for testing mode (visitors/exclude.ts), so
// nothing of the page's runs before its browser is marked, or at all when
// it can't be.

const { startTestingMode, createRouter } = vi.hoisted(() => ({
    startTestingMode: vi.fn<() => Promise<void>>(),
    createRouter: vi.fn(() => "the router")
}))
vi.mock("../visitors/exclude", () => ({ startTestingMode }))
vi.mock("../routeTree.gen", () => ({ routeTree: {} }))
vi.mock("../components/states/not-found", () => ({ NotFound: () => null }))
vi.mock("@tanstack/react-router", () => ({ createRouter }))

afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
})

it("makes no router until testing mode has started", async () => {
    vi.stubGlobal("window", { addEventListener: vi.fn() })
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
    expect(await router).toBe("the router")
})

it("never asks on the server, where the pages are prerendered", async () => {
    const { getRouter } = await import("../router")
    expect(await getRouter()).toBe("the router")
    expect(startTestingMode).not.toHaveBeenCalled()
})
