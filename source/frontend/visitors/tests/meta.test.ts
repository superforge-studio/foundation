import { expect, test } from "vitest"
import { type MetaPage, metaPixel, plainAddress } from "../meta"

// Meta's pixel on a page of the test's own: when it's silent and when it
// runs, by the server's answer and the visitor's, that Meta's script loads
// only once it may see something, and which addresses it may see

const ID = "1234567890123456"

// A promise the test settles itself, for an answer that's still on its way
function later<Value>() {
    let settle: (value: Value) => void = () => {}
    const promise = new Promise<Value>((resolve) => {
        settle = resolve
    })
    return { promise, settle }
}

// A pixel, every call it made to Meta's script, and how many times the
// script was loaded. The server answers `remembered`, and the page may be
// seen while `page.plain` is true.
function setup(remembered: Promise<boolean | null> | boolean | null) {
    const calls: unknown[][] = []
    const page = { plain: true, installs: 0, asked: 0 }
    const handed: MetaPage = {
        askRemembered: async () => {
            page.asked += 1
            return await remembered
        },
        install: (id) => {
            page.installs += 1
            calls.push(["installed", id])
            return (...args) => {
                calls.push(args)
            }
        },
        plain: () => page.plain
    }
    return { pixel: metaPixel(ID, handed), calls, page }
}

// Lets the server's answer arrive
async function answered() {
    await new Promise((resolve) => setTimeout(resolve, 0))
}

test("a remembered visitor's landing is a view, and so is each page after it", async () => {
    const { pixel, calls, page } = setup(true)
    pixel.begin()
    expect(calls).toEqual([])
    await answered()
    pixel.navigated()
    expect(calls).toEqual([
        ["installed", ID],
        ["track", "PageView"],
        ["track", "PageView"]
    ])
    // Begun again, as a dev server's strict mode does, it asks nothing
    pixel.begin()
    expect(page.asked).toBe(1)
})

test("a visitor the site doesn't remember never loads Meta's script, nor sends an event", async () => {
    for (const remembered of [false, null]) {
        const { pixel, calls } = setup(remembered)
        pixel.begin()
        pixel.event("Lead", {})
        await answered()
        pixel.navigated()
        pixel.event("Schedule", {})
        expect(calls).toEqual([])
        expect(pixel.running()).toBe(false)
    }
})

test("the server failing to answer keeps it silent", async () => {
    const { pixel, calls } = setup(Promise.reject(new Error("offline")))
    pixel.begin()
    await answered()
    pixel.navigated()
    expect(calls).toEqual([])
})

test("the app's events wait for the server's answer, and go after the landing's view", async () => {
    const { pixel, calls } = setup(true)
    pixel.begin()
    pixel.event("Lead", { content_name: "newsletter" })
    expect(calls).toEqual([])
    await answered()
    pixel.event("Schedule", {})
    expect(calls).toEqual([
        ["installed", ID],
        ["track", "PageView"],
        ["track", "Lead", { content_name: "newsletter" }],
        ["track", "Schedule", {}]
    ])
})

test("a page Meta may not see sends nothing, and loads nothing until one it may", async () => {
    const { pixel, calls, page } = setup(true)
    page.plain = false
    pixel.begin()
    await answered()
    pixel.event("Lead", {})
    expect(calls).toEqual([])
    expect(page.installs).toBe(0)

    page.plain = true
    pixel.navigated()
    expect(calls).toEqual([
        ["installed", ID],
        ["track", "PageView"]
    ])
    expect(page.installs).toBe(1)
})

test("accepting the banner while the server is asked turns it on, whatever the server answered before it knew", async () => {
    const server = later<boolean | null>()
    const { pixel, calls } = setup(server.promise)
    pixel.begin()
    pixel.answered("given")
    server.settle(false)
    await answered()
    expect(pixel.running()).toBe(true)
    expect(calls).toEqual([
        ["installed", ID],
        ["track", "PageView"]
    ])
})

test("declining stops it at once, and accepting again lets it run", async () => {
    const { pixel, calls } = setup(true)
    pixel.begin()
    await answered()
    pixel.answered("declined")
    pixel.navigated()
    pixel.event("Lead", {})
    expect(pixel.running()).toBe(false)

    pixel.answered("given")
    expect(calls).toEqual([
        ["installed", ID],
        ["track", "PageView"],
        ["consent", "revoke"],
        ["consent", "grant"],
        ["track", "PageView"]
    ])
})

test("declining while the server is asked drops what was waiting", async () => {
    const server = later<boolean | null>()
    const { pixel, calls } = setup(server.promise)
    pixel.begin()
    pixel.event("Lead", {})
    pixel.answered("declined")
    server.settle(true)
    await answered()
    expect(calls).toEqual([])
})

test("an address with only its path, a campaign's tags and a click ID is plain", () => {
    const nothing = () => false
    for (const address of [
        "https://example.com/",
        "https://example.com/pricing",
        "https://example.com/pricing?utm_source=youtube&utm_campaign=build-kit",
        "https://example.com/?fbclid=IwAR2abc&utm_medium=social",
        "https://example.com/?gclid=abc"
    ]) {
        expect(plainAddress(new URL(address), nothing), address).toBe(true)
    }
})

test("an address with anything else in its query isn't plain, nor one with an email address in a tag", () => {
    const nothing = () => false
    for (const address of [
        "https://example.com/unsubscribe?token=abc",
        "https://example.com/?ref=friend",
        "https://example.com/?utm_source=youtube&code=123456",
        "https://example.com/?utm_content=someone@example.com",
        "https://example.com/?utm_content=someone%40example.com"
    ]) {
        expect(plainAddress(new URL(address), nothing), address).toBe(false)
    }
})

test("a fragment is plain only when it names an element on the page, so a link's token never is", () => {
    const anchors = new Set(["get-it", "questions"])
    const anchored = (id: string) => anchors.has(id)
    expect(
        plainAddress(new URL("https://example.com/start#get-it"), anchored)
    ).toBe(true)
    expect(plainAddress(new URL("https://example.com/#"), anchored)).toBe(true)
    expect(
        plainAddress(
            new URL("https://example.com/login#3q2-7cTqg1pZx0Lw"),
            anchored
        )
    ).toBe(false)
    expect(
        plainAddress(new URL("https://example.com/#%E0%A4%A"), anchored)
    ).toBe(false)
})
