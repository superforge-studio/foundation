import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { showNotStarted } from "../not-started"

// The message when testing mode can't start (not-started.ts), on a stand-in
// for the page with only what the message uses.

class Element {
    textContent = ""
    id = ""
    className = ""
    type = ""
    tabIndex = 0
    children: Element[] = []
    attributes = new Map<string, string>()
    focused = false
    constructor(readonly tag: string) {}
    append(...children: Element[]) {
        this.children.push(...children)
    }
    setAttribute(name: string, value: string) {
        this.attributes.set(name, value)
    }
    // Nothing on a page that can't be pressed takes the focus
    focus() {
        this.focused = !page.documentElement.inert
    }
    contains(other: Element): boolean {
        return this === other || this.children.some((it) => it.contains(other))
    }
    find(tag: string): Element[] {
        return this.children.flatMap((it) => [
            ...(it.tag === tag ? [it] : []),
            ...it.find(tag)
        ])
    }
}

type Listener = (event: { target: unknown }) => void

let page: ReturnType<typeof closedPage>
let click: Listener | undefined
const reload = vi.fn()

function closedPage(readyState: "loading" | "interactive") {
    const listeners = new Map<string, () => void>()
    return {
        readyState,
        title: "The page",
        body: new Element("body"),
        documentElement: { inert: true },
        listeners,
        addEventListener: (type: string, listener: () => void) => {
            listeners.set(type, listener)
        },
        createElement: (tag: string) => new Element(tag)
    }
}

beforeEach(() => {
    page = closedPage("interactive")
    vi.stubGlobal("document", page)
    vi.stubGlobal("Node", Element)
    vi.stubGlobal("window", {
        location: { reload },
        // React stops every other click on a page it hasn't started
        addEventListener: (
            type: string,
            listener: Listener,
            options?: { capture?: boolean }
        ) => {
            click = type === "click" && options?.capture ? listener : click
        }
    })
})

afterEach(() => {
    vi.unstubAllGlobals()
    reload.mockClear()
    click = undefined
})

describe("showNotStarted", () => {
    it.each([
        ["cookies-blocked", "Allow cookies for this site"],
        ["server-failed", "Check your internet connection"]
    ] as const)("says what to do about %s", async (because, fix) => {
        const before = page.body
        await showNotStarted(because)
        expect(page.body).not.toBe(before)
        expect(page.title).toBe("Testing mode couldn't start")
        const said = page.body.find("p").map((it) => it.textContent)
        expect(said.join(" ")).toContain(fix)
        expect(page.body.find("button")[0]?.textContent).toBe("Try again")
    })

    it("can be pressed, and is read out whole", async () => {
        await showNotStarted("server-failed")
        expect(page.documentElement.inert).toBe(false)
        const heading = page.body.find("h1")[0]
        expect(heading?.focused).toBe(true)
        expect(heading?.attributes.get("aria-describedby")?.split(" ")).toEqual(
            page.body.find("p").map(({ id }) => id)
        )
    })

    it("loads the page again on Try again, and on nothing else", async () => {
        await showNotStarted("server-failed")
        click?.({ target: page.body.find("h1")[0] })
        expect(reload).not.toHaveBeenCalled()
        click?.({ target: page.body.find("button")[0] })
        expect(reload).toHaveBeenCalledOnce()
    })

    it("waits for a page that's still arriving, which stays closed", async () => {
        page = closedPage("loading")
        vi.stubGlobal("document", page)
        const before = page.body
        const shown = showNotStarted("server-failed")
        await new Promise((resolve) => setTimeout(resolve, 5))
        expect(page.body).toBe(before)
        expect(page.documentElement.inert).toBe(true)
        page.listeners.get("DOMContentLoaded")?.()
        await shown
        expect(page.body).not.toBe(before)
    })
})
