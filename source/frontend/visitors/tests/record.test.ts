import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest"
import { MINUTE, SECOND } from "@/utilities/primitives/durations"
import { uuid } from "@/utilities/primitives/uuid"
import type { PageBatch, VisitorConsent } from "@/utilities/schemas/visits"
import {
    ACTIVE_FOR,
    BURST_GAP,
    RETURN_AFTER,
    recorder,
    SEND_EVERY,
    type Sent
} from "../record"

// The recorder on a clock and senders of the test's own: what goes to the
// app's /api/visits, how it's sent, when the banner asks, and that nothing
// is ever kept on the device

const START = 1_763_445_600_000

const LANDING = {
    path: "/pricing",
    url: "https://example.com/pricing?utm_source=newsletter",
    referrer: "https://news.ycombinator.com/",
    title: "Pricing",
    screen: { width: 1920, height: 1080 },
    viewport: { width: 1280, height: 720 },
    language: "en-US",
    visible: true
}

const BUTTON = {
    tag: "button",
    name: "book-a-call",
    label: null,
    text: "Book a call",
    href: null,
    private: false,
    section: null,
    place: null
}

const ERROR = {
    kind: "error" as const,
    message: "Boom",
    source: null,
    line: null,
    column: null
}

const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// What the server answers when a test doesn't say: taken, and no asking
const TAKEN: Sent = { status: 200, ask: false }

beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "debug").mockImplementation(() => {})
})

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

// A promise the test settles itself, for an answer that's still on its way
function later<Value>() {
    let settle: (value: Value) => void = () => {}
    const promise = new Promise<Value>((resolve) => {
        settle = resolve
    })
    return { promise, settle }
}

// A recorder, what it sent, and its clock. `answers` are the server's
// answers to each batch, in turn, null for none, or a promise for one still
// on its way: TAKEN once they run out. `consents` are its answers to the
// visitor's answers to the banner, in turn: kept once they run out.
function setup({
    answers = [],
    consents = []
}: {
    answers?: (Sent | Promise<Sent>)[]
    consents?: (boolean | Promise<boolean>)[]
} = {}) {
    let clock = START
    const calls: { batch: PageBatch; keepalive: boolean }[] = []
    const answered: VisitorConsent[] = []
    const waiting = [...answers]
    const waiting_consents = [...consents]
    const visitors = recorder({
        now: () => clock,
        send: async (batch, keepalive) => {
            calls.push({ batch, keepalive })
            const answer = waiting.shift()
            return await (answer === undefined ? TAKEN : answer)
        },
        sendConsent: async (consent) => {
            answered.push(consent)
            const answer = waiting_consents.shift()
            return await (answer === undefined ? true : answer)
        }
    })
    onTestFinished(() => visitors.stop())
    return {
        visitors,
        calls,
        answered,
        // Every event sent, in order
        sent: () => calls.flatMap((call) => call.batch.events),
        tick: (milliseconds: number) => {
            clock += milliseconds
        }
    }
}

test("every event goes, with only what happened: who the visitor is, the server says", async () => {
    const { visitors, sent, calls } = setup()
    visitors.begin(LANDING)
    visitors.clicked(BUTTON, LANDING.url)
    visitors.track("booked-a-call", { plan: "monthly" })
    visitors.failed(ERROR)
    visitors.navigated("/about", "About")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)

    expect(sent().map((event) => event.name)).toEqual([
        "view",
        "click",
        "booked-a-call",
        "error",
        "leave",
        "view"
    ])
    for (const event of sent()) {
        expect(Object.keys(event).sort()).toEqual([
            "at",
            "id",
            "name",
            "path",
            "properties"
        ])
    }
    expect(sent()[0]).toEqual({
        id: expect.stringMatching(UUID),
        name: "view",
        at: START,
        path: "/pricing",
        properties: {
            title: "Pricing",
            referrer: "news.ycombinator.com",
            utm_source: "newsletter",
            screen: "1920x1080",
            viewport: "1280x720",
            language: "en-US"
        }
    })
    expect(sent()[5]).toEqual({
        id: expect.stringMatching(UUID),
        name: "view",
        at: START,
        path: "/about",
        properties: { title: "About" }
    })
    expect(calls[0]?.batch.sent_at).toBe(START)
})

test("what's said as a page is drawn is that page's, after its view", async () => {
    const { visitors, sent } = setup()
    visitors.begin(LANDING)
    visitors.drawing("/funnel/spring")
    visitors.track("form-left", { form: "book" })
    visitors.track("form-loaded", { form: "spring" }, { drawn: true })
    visitors.navigated("/funnel/spring", "Spring")
    // Drawn later on a page already resolved, it waits for nothing
    visitors.track("form-loaded", { form: "later" }, { drawn: true })
    await vi.advanceTimersByTimeAsync(SEND_EVERY)

    expect(
        sent().map(({ name, path, properties }) => [
            name,
            path,
            properties.form
        ])
    ).toEqual([
        ["view", "/pricing", undefined],
        ["form-left", "/pricing", "book"],
        ["leave", "/pricing", undefined],
        ["view", "/funnel/spring", undefined],
        ["form-loaded", "/funnel/spring", "spring"],
        ["form-loaded", "/funnel/spring", "later"]
    ])
})

test("the page drawn again, as its query changes, keeps what was said", async () => {
    const { visitors, sent } = setup()
    visitors.begin(LANDING)
    visitors.drawing("/pricing")
    visitors.track("form-loaded", { form: "book" }, { drawn: true })
    visitors.navigated("/pricing", "Pricing")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(sent().map(({ name, path }) => [name, path])).toEqual([
        ["view", "/pricing"],
        ["form-loaded", "/pricing"]
    ])
})

test("a page drawn on the way to another was never viewed, nor what was said on it", async () => {
    const { visitors, sent } = setup()
    visitors.begin(LANDING)
    visitors.drawing("/passed")
    visitors.track("form-loaded", { form: "passed" }, { drawn: true })
    visitors.drawing("/about")
    visitors.track("form-loaded", { form: "about" }, { drawn: true })
    visitors.navigated("/about", "About")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(
        sent()
            .filter(({ name }) => name === "form-loaded")
            .map(({ path, properties }) => [path, properties.form])
    ).toEqual([["/about", "about"]])
})

test("nothing is kept on the device, whatever happens on the page", async () => {
    // Every way a page keeps something, each noting what touches it
    const touched: string[] = []
    function noting(name: string) {
        return new Proxy(
            {},
            {
                get(_target, property) {
                    touched.push(`${name}.${String(property)}`)
                    return undefined
                },
                set(_target, property) {
                    touched.push(`${name}.${String(property)}`)
                    return true
                }
            }
        )
    }
    for (const name of [
        "localStorage",
        "sessionStorage",
        "indexedDB",
        "caches",
        "document"
    ]) {
        vi.stubGlobal(name, noting(name))
    }

    const { visitors, sent } = setup({ answers: [null] })
    visitors.begin(LANDING)
    visitors.clicked(BUTTON, LANDING.url)
    visitors.track("booked-a-call", {})
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    visitors.hidden()
    visitors.shown()
    visitors.answer("given")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)

    expect(sent().length).toBeGreaterThan(0)
    expect(touched).toEqual([])
})

test("the banner asks when the server's latest answer says to, and stops when it says not to", async () => {
    const { visitors } = setup({
        answers: [
            { status: 200, ask: true },
            { status: 200, ask: true },
            { status: 200, ask: false }
        ]
    })
    const changed = vi.fn()
    visitors.onAskingChange(changed)
    expect(visitors.asking()).toBe(false)

    visitors.begin(LANDING)
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(visitors.asking()).toBe(true)

    visitors.navigated("/about", "About")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(visitors.asking()).toBe(true)

    visitors.navigated("/contact", "Contact")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(visitors.asking()).toBe(false)
    // Once as it began asking, once as it stopped
    expect(changed).toHaveBeenCalledTimes(2)
})

test("a failed or refused batch leaves the banner as it was", async () => {
    const { visitors } = setup({
        answers: [{ status: 200, ask: true }, { status: 400, ask: false }, null]
    })
    visitors.begin(LANDING)
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    visitors.navigated("/about", "About")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    visitors.navigated("/contact", "Contact")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(visitors.asking()).toBe(true)
})

test("answering hides the banner at once and sends the answer, and a batch the server answered before it knew can't ask again", async () => {
    const first = later<Sent>()
    const consent = later<boolean>()
    const second = later<Sent>()
    const { visitors, answered } = setup({
        answers: [
            { status: 200, ask: true },
            first.promise,
            second.promise,
            { status: 200, ask: true }
        ],
        consents: [consent.promise]
    })
    visitors.begin(LANDING)
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(visitors.asking()).toBe(true)

    // A batch on its way as the visitor answers
    visitors.navigated("/about", "About")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    visitors.answer("given")
    expect(visitors.asking()).toBe(false)
    expect(answered).toEqual(["given"])
    first.settle({ status: 200, ask: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(visitors.asking()).toBe(false)

    // A batch sent while the answer is on its way
    visitors.navigated("/contact", "Contact")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    second.settle({ status: 200, ask: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(visitors.asking()).toBe(false)

    // Once the server has it, its answers count again, as when the owner
    // has since changed whom the site asks
    consent.settle(true)
    visitors.navigated("/", "Home")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(visitors.asking()).toBe(true)
})

test("an answer the server didn't keep is asked for again by the next batch", async () => {
    const { visitors, answered } = setup({
        answers: [
            { status: 200, ask: true },
            { status: 200, ask: true }
        ],
        consents: [false]
    })
    visitors.begin(LANDING)
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    visitors.answer("declined")
    expect(visitors.asking()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)

    visitors.navigated("/about", "About")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(answered).toEqual(["declined"])
    expect(visitors.asking()).toBe(true)
})

test("a page is viewed once as it lands, then once for each new path", async () => {
    const { visitors, sent } = setup()
    visitors.begin(LANDING)
    // A dev server's strict mode starts it twice
    visitors.begin(LANDING)
    visitors.navigated("/pricing", "Pricing")
    visitors.navigated("/pricing?plan=yearly", "Pricing")
    visitors.navigated("/about", "")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)

    expect(sent().map((event) => [event.name, event.path])).toEqual([
        ["view", "/pricing"],
        ["leave", "/pricing"],
        ["view", "/about"]
    ])
    // A page with no title says none
    expect(sent()[2]?.properties).toEqual({})
})

test("a leave says how far down the page went, and how long it was visible", async () => {
    const { visitors, sent, calls, tick } = setup()
    visitors.begin(LANDING)
    visitors.scrolled(40)
    visitors.scrolled(80)
    visitors.scrolled(60)
    tick(12 * SECOND)
    visitors.hidden()
    // Hidden for a minute, then back for three seconds
    tick(MINUTE)
    visitors.shown()
    tick(3 * SECOND)
    visitors.navigated("/about", "About")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)

    const leaves = sent().filter((event) => event.name === "leave")
    expect(leaves.map((event) => event.properties)).toEqual([
        { scroll: 80, visible_ms: 12 * SECOND, active_ms: 12 * SECOND },
        { scroll: 80, visible_ms: 3 * SECOND, active_ms: 3 * SECOND }
    ])
    // What was waiting as the page hid went at once, to outlive it
    expect(calls[0]?.keepalive).toBe(true)
    expect(calls[0]?.batch.events.map((event) => event.name)).toEqual([
        "view",
        "leave"
    ])
})

test("a page never on screen says it was visible for exactly 0, whatever happens on it", () => {
    // What the server tells a visit nobody saw by (backend/visits/robots.ts)
    const { visitors, sent, tick } = setup()
    visitors.begin({ ...LANDING, visible: false })
    tick(8 * SECOND)
    visitors.scrolled(100)
    visitors.active()
    visitors.clicked(BUTTON, LANDING.url)
    visitors.navigated("/about", "About")
    tick(8 * SECOND)
    visitors.hidden()
    const leaves = sent().filter((event) => event.name === "leave")
    expect(leaves.map((event) => event.properties)).toEqual([
        { scroll: 100, visible_ms: 0, active_ms: 0 },
        { scroll: 0, visible_ms: 0, active_ms: 0 }
    ])
})

test("a page opened behind another leaves nothing until it's left, and counts from when it's shown", () => {
    const { visitors, sent, tick } = setup()
    visitors.begin({ ...LANDING, visible: false })
    tick(10 * MINUTE)
    visitors.shown()
    tick(4 * SECOND)
    visitors.hidden()
    // Closed while it's hidden, which says nothing more
    visitors.hidden()
    const leaves = sent().filter((event) => event.name === "leave")
    expect(leaves.map((event) => event.properties.visible_ms)).toEqual([
        4 * SECOND
    ])
})

test("a page sends its first ten errors", async () => {
    const { visitors, sent } = setup()
    visitors.begin(LANDING)
    for (let error = 0; error < 15; error++) {
        visitors.failed(ERROR)
    }
    visitors.navigated("/about", "About")
    visitors.failed(ERROR)
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    const errors = sent().filter((event) => event.name === "error")
    expect(errors.filter((event) => event.path === "/pricing")).toHaveLength(10)
    expect(errors.filter((event) => event.path === "/about")).toHaveLength(1)
})

test("the app's events are checked as Infra checks them, and never take the script's names", async () => {
    const { visitors, sent } = setup()
    visitors.begin(LANDING)
    visitors.track("Booked a call", {})
    visitors.track("view", {})
    visitors.track("rage-click", {})
    visitors.track("booked-a-call", { notes: "x".repeat(1001) })
    visitors.track("booked-a-call", { plan: "monthly", seats: 3 })
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(sent().map((event) => event.name)).toEqual(["view", "booked-a-call"])
    expect(console.warn).toHaveBeenCalledTimes(4)
})

test("events go every five seconds, at most 100 a call", async () => {
    const { visitors, calls } = setup()
    visitors.begin(LANDING)
    for (let event = 0; event < 249; event++) {
        visitors.track("tried", {})
    }
    await vi.advanceTimersByTimeAsync(SEND_EVERY - 1)
    expect(calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(3 * SEND_EVERY)
    expect(calls.map((call) => call.batch.events.length)).toEqual([
        100, 100, 50
    ])
    expect(calls.every((call) => !call.keepalive)).toBe(true)
})

test("a batch the server refuses is dropped, and one it couldn't take is tried again, later each time", async () => {
    const refused = setup({ answers: [{ status: 400, ask: false }] })
    refused.visitors.begin(LANDING)
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(refused.calls).toHaveLength(1)

    const down = setup({
        answers: [null, { status: 503, ask: false }, TAKEN]
    })
    down.visitors.begin(LANDING)
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(down.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2 * SEND_EVERY)
    expect(down.calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(4 * SEND_EVERY - 1)
    expect(down.calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(down.calls).toHaveLength(3)
    // The same view each time, until it went
    expect(
        down.calls.map((call) => call.batch.events.map((event) => event.at))
    ).toEqual([[START], [START], [START]])
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(down.calls).toHaveLength(3)
})

test("an event keeps its ID each time it's sent, and no two share one", async () => {
    const { visitors, calls } = setup({ answers: [null] })
    visitors.begin(LANDING)
    visitors.clicked(BUTTON, LANDING.url)
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    // The answer never came, as when the visitor moves to another page
    visitors.hidden()
    await vi.advanceTimersByTimeAsync(0)
    const [first, again] = calls.map((call) =>
        call.batch.events.map((event) => event.id)
    )
    expect(first).toHaveLength(2)
    expect(again?.slice(0, 2)).toEqual(first)
    expect(again).toHaveLength(3)
    expect(new Set(again).size).toBe(3)
})

test("a batch sent as the page hides goes once, though the page is then left before its answer", async () => {
    // Chrome fails the request it delivers all the same just before it says
    // the page is going, or just after, and then says it hid again
    for (const fails of ["before", "after"]) {
        const { visitors, calls } = setup({ answers: [null] })
        visitors.begin(LANDING)
        visitors.hidden()
        if (fails === "before") {
            await vi.advanceTimersByTimeAsync(0)
        }
        visitors.hidden()
        await vi.advanceTimersByTimeAsync(0)
        visitors.hidden()
        expect(calls).toHaveLength(1)
        expect(calls[0]?.keepalive).toBe(true)

        // Still there after all, as from the browser's cache: it may never
        // have arrived, so it goes again, with the IDs it had
        visitors.shown()
        await vi.advanceTimersByTimeAsync(2 * SEND_EVERY)
        expect(calls).toHaveLength(2)
        expect(calls[1]?.batch.events).toEqual(calls[0]?.batch.events)
    }
})

test("a batch that failed as the page hid goes with the next, though they come back only for a moment", async () => {
    const { visitors, calls, tick } = setup({ answers: [null] })
    visitors.begin(LANDING)
    visitors.hidden()
    await vi.advanceTimersByTimeAsync(0)
    visitors.shown()
    tick(SECOND)
    visitors.hidden()
    expect(
        calls.map((call) => call.batch.events.map((event) => event.name))
    ).toEqual([
        ["view", "leave"],
        ["view", "leave", "leave"]
    ])
})

test("a batch that leaving the page canceled goes again as it's left", async () => {
    const { visitors, calls } = setup({ answers: [null] })
    visitors.begin(LANDING)
    // The page's ordinary send, on its way as the page is left
    vi.advanceTimersByTime(SEND_EVERY)
    visitors.hidden()
    await vi.advanceTimersByTimeAsync(0)
    visitors.hidden()
    expect(calls.map((call) => call.keepalive)).toEqual([false, true, true])
    expect(calls[2]?.batch.events).toEqual(calls[0]?.batch.events)
})

test("an event has an ID on a page without HTTPS too, where the browser makes none itself", () => {
    vi.stubGlobal("crypto", {
        getRandomValues: crypto.getRandomValues.bind(crypto)
    })
    const ids = Array.from({ length: 50 }, uuid)
    expect(ids.every((id) => UUID.test(id))).toBe(true)
    expect(new Set(ids).size).toBe(50)
})

test("while the server is down, a hiding page tries once more, and what didn't go waits in memory for the page's return", async () => {
    const { visitors, calls } = setup({ answers: [null, null] })
    visitors.begin(LANDING)
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    visitors.hidden()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.map((call) => call.keepalive)).toEqual([false, true])

    // After the wait two failures call for
    visitors.shown()
    await vi.advanceTimersByTimeAsync(4 * SEND_EVERY)
    expect(calls).toHaveLength(3)
    expect(calls[2]?.batch.events.map((event) => event.name)).toEqual([
        "view",
        "leave"
    ])
})

test("a page is read while the visitor does something, and for 15 seconds after, never while it sits idle", async () => {
    const { visitors, sent, tick } = setup()
    visitors.begin(LANDING)
    // Landing counts as doing something; then nothing for 40 seconds
    tick(40 * SECOND)
    visitors.active()
    tick(5 * SECOND)
    visitors.active()
    tick(2 * MINUTE)
    visitors.navigated("/about", "About")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)

    const leave = sent().find((event) => event.name === "leave")
    expect(leave?.properties).toMatchObject({
        visible_ms: 40 * SECOND + 5 * SECOND + 2 * MINUTE,
        active_ms: ACTIVE_FOR + 5 * SECOND + ACTIVE_FOR
    })
})

test("a leave lists each part of the page seen, for how long, and only while it showed", async () => {
    const { visitors, sent, tick } = setup()
    visitors.begin(LANDING)
    visitors.sectionsInView(["hero"])
    tick(4 * SECOND)
    visitors.sectionsInView(["hero", "pricing"])
    tick(2 * SECOND)
    visitors.sectionsInView(["pricing", "Not A Name"])
    tick(6 * SECOND)
    visitors.hidden()
    // Hidden for a minute, still on the pricing, then back for three
    // seconds
    tick(MINUTE)
    visitors.shown()
    tick(3 * SECOND)
    visitors.navigated("/about", "About")
    await vi.advanceTimersByTimeAsync(SEND_EVERY)

    const leaves = sent().filter((event) => event.name === "leave")
    expect(leaves.map((event) => event.properties.sections)).toEqual([
        "hero:6,pricing:8",
        "pricing:3"
    ])
    // A page with no parts says none
    expect(sent().at(-1)?.properties).not.toHaveProperty("sections")
})

test("a leave says how fast the page was: its largest paint once, its worst window of shifts, and its slowest interaction", async () => {
    const { visitors, sent, tick } = setup()
    visitors.begin({ ...LANDING, measures: { shifts: true } })
    visitors.painted(900)
    visitors.painted(1840.6)
    // One window of shifts, 0.15 in all; a second, after a second's gap,
    // of 0.05; and one just after the visitor did something, left out
    visitors.shifted(0.1, 2000, false)
    visitors.shifted(0.05, 2500, false)
    visitors.shifted(0.05, 4000, false)
    visitors.shifted(0.4, 4100, true)
    visitors.interacted(1, 80)
    visitors.interacted(1, 120)
    visitors.interacted(2, 64)
    visitors.interacted(0, 900)
    tick(10 * SECOND)
    visitors.hidden()
    tick(SECOND)
    visitors.shown()
    tick(SECOND)
    visitors.navigated("/about", "About")
    // Another page's paint isn't the landing's
    visitors.painted(300)
    tick(SECOND)
    visitors.hidden()
    await vi.advanceTimersByTimeAsync(SEND_EVERY)

    const leaves = sent().filter((event) => event.name === "leave")
    expect(leaves[0]?.properties).toMatchObject({
        lcp_ms: 1841,
        cls: 0.15,
        inp_ms: 120
    })
    // What was measured since the last leave: none of it again
    expect(leaves[1]?.properties).toMatchObject({ cls: 0 })
    expect(leaves[1]?.properties).not.toHaveProperty("lcp_ms")
    expect(leaves[1]?.properties).not.toHaveProperty("inp_ms")
    expect(leaves[2]?.properties).not.toHaveProperty("lcp_ms")
})

test("a page whose browser can't measure shifts says nothing of them", async () => {
    const { visitors, sent } = setup()
    visitors.begin(LANDING)
    visitors.hidden()
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(sent()[1]?.properties).not.toHaveProperty("cls")
})

test("three or more clicks in one place, each within 700 ms of the last, are one rage click, sent as the burst ends", async () => {
    const { visitors, sent, tick } = setup()
    visitors.begin(LANDING)
    const press = (x: number) => {
        visitors.pressed(
            { screen_x: x, screen_y: 300, element: BUTTON },
            LANDING.url
        )
    }
    for (const x of [100, 104, 98, 110]) {
        press(x)
        tick(200)
        vi.advanceTimersByTime(200)
    }
    // Ended once 700 ms pass with no more
    vi.advanceTimersByTime(BURST_GAP)
    // Two clicks, then a third too far away: no burst
    press(500)
    tick(100)
    press(505)
    tick(100)
    press(600)
    vi.advanceTimersByTime(BURST_GAP)
    // Three far apart in time: none either
    for (let each = 0; each < 3; each++) {
        tick(BURST_GAP + 1)
        press(800)
    }
    // A burst the page hides in the middle of is sent as it hides
    for (let each = 0; each < 3; each++) {
        tick(50)
        press(20)
    }
    visitors.hidden()
    await vi.advanceTimersByTimeAsync(SEND_EVERY)

    const rages = sent().filter((event) => event.name === "rage-click")
    expect(rages.map((event) => event.properties)).toEqual([
        { target: "book-a-call", text: "Book a call", clicks: 4 },
        { target: "book-a-call", text: "Book a call", clicks: 3 }
    ])
})

test("clicks that did nothing are one dead click, with how many there were", async () => {
    const { visitors, sent } = setup()
    visitors.begin(LANDING)
    visitors.deadClicked(
        { ...BUTTON, name: null, text: "Next" },
        LANDING.url,
        2
    )
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(sent()[1]).toMatchObject({
        name: "dead-click",
        properties: { target: "button", text: "Next", clicks: 2 }
    })
})

test("a page opened from a notification is a view of its own, even of the page already showing", async () => {
    const { visitors, sent } = setup()
    visitors.begin(LANDING)
    visitors.navigated("/pricing", "Pricing", {
        viewport: { width: 390, height: 844 },
        from: "push"
    })
    await vi.advanceTimersByTimeAsync(SEND_EVERY)
    expect(sent().map((event) => event.name)).toEqual(["view", "leave", "view"])
    expect(sent()[2]?.properties).toEqual({
        title: "Pricing",
        viewport: "390x844",
        opened_from: "push"
    })
})

// The names of what was sent, with `returned` where a view says so
function names(sent: PageBatch["events"]) {
    return sent.map(({ name, properties }) =>
        properties.returned === true ? `${name} returned` : name
    )
}

test("a page come back to after half an hour is viewed again once the visitor does something", () => {
    const { visitors, sent, tick } = setup()
    visitors.begin(LANDING)
    tick(10 * SECOND)
    visitors.hidden()
    tick(RETURN_AFTER + MINUTE)
    visitors.shown()
    tick(SECOND)
    // The pointer crossing the page, or the page scrolling itself, isn't it
    visitors.moved()
    tick(SECOND)
    visitors.active()
    visitors.active()
    visitors.clicked(BUTTON, LANDING.url)
    tick(8 * SECOND)
    visitors.hidden()

    expect(names(sent())).toEqual([
        "view",
        "leave",
        "view returned",
        "click",
        "leave"
    ])
    // What's of the page, and nothing of where they came from the first time
    expect(sent()[2]).toMatchObject({
        path: "/pricing",
        properties: {
            title: "Pricing",
            viewport: "1280x720",
            returned: true
        }
    })
    expect(sent()[2]?.properties).not.toHaveProperty("referrer")
    expect(sent()[2]?.properties).not.toHaveProperty("utm_source")
    // Each leave says only its own stretch
    expect(sent()[4]?.properties.visible_ms).toBe(10 * SECOND)
})

test("a page only passed through after half an hour isn't viewed again, however often", () => {
    const { visitors, sent, tick } = setup()
    visitors.begin(LANDING)
    visitors.hidden()
    tick(RETURN_AFTER + MINUTE)
    visitors.shown()
    visitors.moved()
    tick(SECOND)
    visitors.hidden()
    expect(names(sent())).toEqual(["view", "leave", "leave"])

    // Passing through didn't bring them back, so doing something soon
    // after still does
    tick(10 * MINUTE)
    visitors.shown()
    visitors.active()
    visitors.hidden()
    expect(names(sent()).slice(3)).toEqual(["view returned", "leave"])
})

test("a page back within half an hour, or read all along, isn't viewed again", () => {
    const { visitors, sent, tick } = setup()
    visitors.begin(LANDING)
    // Read for an hour, with the pointer alone for part of it
    for (let minute = 0; minute < 60; minute += 10) {
        tick(10 * MINUTE)
        if (minute % 20 === 0) {
            visitors.moved()
        } else {
            visitors.active()
        }
    }
    visitors.hidden()
    tick(RETURN_AFTER)
    visitors.shown()
    visitors.active()
    visitors.hidden()
    expect(names(sent())).toEqual(["view", "leave", "leave"])
})

test("a page left showing for an hour with nobody there is left, then viewed again, as they return", () => {
    const { visitors, sent, tick } = setup()
    visitors.begin(LANDING)
    tick(MINUTE)
    visitors.active()
    tick(60 * MINUTE)
    visitors.active()
    tick(5 * SECOND)
    visitors.hidden()
    expect(names(sent())).toEqual(["view", "leave", "view returned", "leave"])
    // What was read before stays with the leave of before
    expect(sent()[1]?.properties.active_ms).toBe(2 * ACTIVE_FOR)
    expect(sent()[3]?.properties).toMatchObject({
        visible_ms: 5 * SECOND,
        active_ms: 5 * SECOND
    })
})
