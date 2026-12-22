import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
    asksForTesting,
    CLOSE_UNTIL_MARKED,
    excludePreview,
    startTestingMode
} from "../exclude"

// Testing mode starting, or not (exclude.ts), with a stand-in for the page
// and for the server.

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
    vi.unstubAllGlobals()
})

const LINK = "https://example.com/book?a=1&tracking_exclude=1#start"

describe("excludePreview", () => {
    it("waits for the cookie, and keeps the rest of the address", async () => {
        const mark = vi
            .fn()
            .mockResolvedValueOnce(false)
            .mockResolvedValue(true)
        expect(await excludePreview(LINK, mark)).toEqual({
            ok: true,
            data: "https://example.com/book?a=1#start"
        })
        expect(mark).toHaveBeenCalledTimes(2)
    })

    it("marks a browser that's marked already once", async () => {
        const mark = vi.fn().mockResolvedValue(true)
        expect((await excludePreview(LINK, mark)).ok).toBe(true)
        expect(mark).toHaveBeenCalledTimes(1)
    })

    it("tells a browser that doesn't keep the cookie from a server that failed", async () => {
        expect(await excludePreview(LINK, async () => false)).toEqual({
            ok: false,
            error: "cookies-blocked"
        })
        const refused = async () => {
            throw new Error("The server refused")
        }
        expect(await excludePreview(LINK, refused)).toEqual({
            ok: false,
            error: "server-failed"
        })
        const failing_again = vi
            .fn()
            .mockResolvedValueOnce(false)
            .mockImplementation(refused)
        expect(await excludePreview(LINK, failing_again)).toEqual({
            ok: false,
            error: "server-failed"
        })
    })
})

describe("CLOSE_UNTIL_MARKED", () => {
    it.each([
        ["", false],
        ["?a=1", false],
        ["?tracking_exclude", false],
        ["?tracking_exclude=0", false],
        ["?tracking_exclude=1", true],
        ["?a=1&tracking_exclude=1", true],
        ["?tracking_exclude=0&tracking_exclude=1", true]
    ])("closes a page at %s: %s, as asksForTesting says", (search, closed) => {
        const document = { documentElement: {} }
        new Function("location", "document", CLOSE_UNTIL_MARKED)(
            { search },
            document
        )
        expect(document.documentElement).toEqual(closed ? { inert: true } : {})
        expect(asksForTesting(new URL(`https://example.com/${search}`))).toBe(
            closed
        )
    })
})

describe("startTestingMode", () => {
    // A page at `href`, with whether it can be pressed and its address
    function page(href: string) {
        const documentElement = { inert: false }
        const history = { state: { key: "kept" }, replaceState: vi.fn() }
        vi.stubGlobal("document", { documentElement })
        vi.stubGlobal("window", { location: { href }, history })
        return { documentElement, history }
    }

    it.each([
        "https://example.com/book?a=1",
        "https://example.com/?tracking_exclude=0",
        "https://example.com/?tracking_exclude"
    ])("leaves %s alone", async (href) => {
        const { documentElement, history } = page(href)
        Object.freeze(documentElement)
        const mark = vi.fn()
        const show = vi.fn()
        await startTestingMode(mark, show)
        expect(mark).not.toHaveBeenCalled()
        expect(show).not.toHaveBeenCalled()
        expect(history.replaceState).not.toHaveBeenCalled()
    })

    it("lets the page start once the browser is marked, and not be pressed before", async () => {
        const { documentElement, history } = page(LINK)
        const mark = vi.fn(async () => {
            expect(documentElement.inert).toBe(true)
            expect(history.replaceState).not.toHaveBeenCalled()
            return true
        })
        const show = vi.fn()
        await startTestingMode(mark, show)
        expect(mark).toHaveBeenCalled()
        expect(documentElement.inert).toBe(false)
        expect(history.replaceState).toHaveBeenCalledWith(
            history.state,
            "",
            "https://example.com/book?a=1#start"
        )
        expect(show).not.toHaveBeenCalled()
    })

    it("shows why it can't, and never lets the page start, nor throws", async () => {
        const { documentElement, history } = page(LINK)
        const show = vi.fn(async () => {
            // The message lets go of it, once it's there (not-started.ts)
            expect(documentElement.inert).toBe(true)
        })
        const settled = vi.fn()
        startTestingMode(async () => false, show).then(settled, settled)
        await vi.waitFor(() => expect(show).toHaveBeenCalled())
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(show).toHaveBeenCalledExactlyOnceWith("cookies-blocked")
        expect(settled).not.toHaveBeenCalled()
        expect(history.replaceState).not.toHaveBeenCalled()
    })
})
