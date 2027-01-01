import { MINUTE, SECOND } from "@/utilities/primitives/durations"
import { uuid } from "@/utilities/primitives/uuid"
import {
    type EventProperties,
    event_name,
    event_properties
} from "@/utilities/schemas/events"
import type {
    PageBatch,
    PageEvent,
    VisitorConsent
} from "@/utilities/schemas/visits"
import { SCRIPT_EVENTS } from "@/utilities/visitors"
import {
    type ClickedElement,
    clickProperties,
    errorProperties,
    type Landing,
    landingProperties,
    type PageError,
    pagePath,
    returnProperties,
    type Size,
    sectionName,
    sectionsProperty,
    viewProperties
} from "./describe"
import { KEEPALIVE_BYTES, queued, takeBatch } from "./queue"

// What happens on the site's pages, as events for the app's server to
// keep: a recorder for the page's life, which browser.ts feeds what the
// browser tells it. It keeps nothing on the device, only in the page's
// memory, and touches no page itself, only the clock and the senders it's
// handed, so the tests run it in Node. Who the visitor is, the server says
// (backend/visits/). README.md here has what's recorded.

/** How long the queue waits before it sends what's in it. */
export const SEND_EVERY = 5 * SECOND

/** The longest it waits between tries while the app's server is down. */
export const LONGEST_WAIT = 5 * MINUTE

/** The most errors a page sends, so one in a loop isn't sent forever. */
export const ERRORS_A_PAGE = 10

/**
 * How long after the visitor last typed, scrolled, pressed or moved the
 * pointer a visible page counts as being read: its `active_ms`.
 */
export const ACTIVE_FOR = 15 * SECOND

/**
 * How long with nothing from the visitor until what they do next is a
 * return, a visit of its own with a view of its own: as long as the server
 * waits before it starts one (`VISIT_GAP`, backend/visits/record.ts).
 */
export const RETURN_AFTER = 30 * MINUTE

/**
 * Clicks in one place, each within this long of the last, are a burst:
 * three or more of them, a rage click.
 */
export const BURST_GAP = 700

/** How far from a burst's first click, in CSS pixels, another can be. */
export const BURST_REACH = 24

/** How many clicks in a burst make it a rage click. */
export const RAGE_CLICKS = 3

// A layout shift ends its window after a second with none, or five
// seconds after the window began, as Google's CLS counts them
const SHIFT_GAP = SECOND
const SHIFT_WINDOW = 5 * SECOND

// INP leaves out the slowest interaction of every fifty, as Google's does
const INTERACTIONS_PER_OUTLIER = 50

/**
 * What the app's server answered a batch: its status, and whether the page
 * asks the visitor before they're remembered, which only a 200 says; or
 * null when nothing answered.
 */
export type Sent = { status: number; ask: boolean } | null

/**
 * Sends one batch to the app's /api/visits. `keepalive` as the page hides,
 * so it goes after the page does.
 */
export type Send = (batch: PageBatch, keepalive: boolean) => Promise<Sent>

/**
 * Sends the visitor's answer to the banner to /api/visits/consent: whether
 * the server kept it.
 */
export type SendConsent = (consent: VisitorConsent) => Promise<boolean>

// The page being looked at, and what's been seen of it. What a leave
// sends is what happened since the last, so a page left and come back to
// sends each stretch once.
type Page = {
    path: string
    // What its view says again if they come back to it
    again: EventProperties
    // When the visitor was last known to be here: its view, what they did,
    // and the page hiding, each within RETURN_AFTER of the last
    here_at: number
    // Whether its view has a leave still to come
    open: boolean
    // Since when it's been visible, or null while it's hidden
    visible_since: number | null
    // How far down it's been scrolled, 0 to 100
    deepest: number
    // How many of its errors were sent
    errors: number
    // Whether it's the page the visitor landed on, the one page whose
    // largest paint is its own, and that paint once measured, until its
    // first leave sends it
    landing: boolean
    largest_paint: number | null
    // How long it's been read since the last leave, and the stretch it's
    // being read in now: from when, and until when unless the visitor
    // does something
    active_ms: number
    active_since: number | null
    active_until: number
    // Its parts in the window now, each since when, or null while the page
    // is hidden; and each part seen since the last leave, for how long
    in_view: Map<string, number | null>
    seen: Map<string, number>
    // Its layout shifts since the last leave: the worst window's total,
    // and the window open now
    shifts: number
    shift_window: { total: number; began: number; last: number } | null
    // Its interactions since the last leave, each by its ID, and the
    // longest any of its events took
    interactions: Map<number, number>
}

// A burst of clicks in one place: where the first was, on the screen, the
// last's time, how many, and the first's event, to send as a rage click
type Burst = {
    x: number
    y: number
    last: number
    clicks: number
    properties: EventProperties
}

/** A press anywhere on the page, which the script looks for bursts in. */
export type Press = {
    // Where on the screen, in CSS pixels
    screen_x: number
    screen_y: number
    // What it was on: a link or a button, or else what was under it
    element: ClickedElement
}

/** What the browser can measure of a page beyond the rest. */
export type Measures = {
    // Whether it reports layout shifts, so a page with none has a `cls` of 0
    shifts: boolean
}

export type Recorder = ReturnType<typeof recorder>

export function recorder({
    now,
    send,
    sendConsent
}: {
    now: () => number
    send: Send
    sendConsent: SendConsent
}) {
    let queue: PageEvent[] = []
    let page: Page | null = null
    let burst: Burst | null = null
    let burst_timer: ReturnType<typeof setTimeout> | null = null
    let measures: Measures = { shifts: false }
    let visible = true
    // What the page sent as it hid, to outlive it, and heard no answer to
    let outliving: PageEvent[] = []
    let failures = 0
    let sending = false
    let timer: ReturnType<typeof setTimeout> | null = null
    // Whether the banner asks the visitor, as the server's latest answer
    // said
    let asking = false
    // The visitor's answers to the banner on this page, counted as each is
    // given and again as each reaches the server, and how many are on
    // their way: the answer to a batch sent before the server knew can't
    // ask them again
    let answer_changes = 0
    let answers_on_the_way = 0
    const listeners = new Set<() => void>()
    // The page the router is drawing, from just before it's drawn until
    // it's resolved, when its view is recorded, and null the rest of the
    // time; and what was said as it was drawn, each held until that view
    let drawing: string | null = null
    let held: { path: string; name: string; properties: EventProperties }[] = []

    // An event about the page now, with the ID it keeps however often it's
    // sent, so the server keeps it once
    function add(name: string, properties: EventProperties) {
        queue = queued(queue, [
            {
                id: uuid(),
                name,
                at: now(),
                path: page?.path ?? "/",
                properties
            }
        ])
        schedule(SEND_EVERY)
    }

    function view(path: string, properties: EventProperties, landing: boolean) {
        const at = now()
        page = {
            path: pagePath(path),
            again: returnProperties(properties),
            here_at: at,
            open: true,
            visible_since: visible ? at : null,
            deepest: 0,
            errors: 0,
            landing,
            largest_paint: null,
            active_ms: 0,
            active_since: visible ? at : null,
            active_until: at + ACTIVE_FOR,
            in_view: new Map(),
            seen: new Map(),
            shifts: 0,
            shift_window: null,
            interactions: new Map()
        }
        add("view", properties)
    }

    // The stretch the page is being read in, ended at `at` and counted
    function endStretch(current: Page, at: number) {
        if (current.active_since !== null) {
            current.active_ms += Math.max(
                Math.min(at, current.active_until) - current.active_since,
                0
            )
            current.active_since = null
        }
    }

    // The visitor did something on a page that's showing: it's being read
    // for ACTIVE_FOR from now
    function activeAt(current: Page, at: number) {
        if (current.active_since !== null && at <= current.active_until) {
            current.active_until = at + ACTIVE_FOR
        } else {
            endStretch(current, at)
            current.active_since = at
            current.active_until = at + ACTIVE_FOR
        }
    }

    // The page showing again from `at`: open, and read from now
    function reopen(current: Page, at: number) {
        current.open = true
        current.visible_since = at
        activeAt(current, at)
        for (const name of current.in_view.keys()) {
            current.in_view.set(name, at)
            current.seen.set(name, current.seen.get(name) ?? 0)
        }
    }

    // The visitor is here still, unless they've been gone so long that only
    // doing something says they're back
    function stillHere(current: Page, at: number) {
        if (at - current.here_at <= RETURN_AFTER) {
            current.here_at = at
        }
    }

    // The visitor did something themselves. After RETURN_AFTER with nothing
    // from them it's a return to a page left open, which is viewed again: a
    // page left showing all along is left first, so what was read of it
    // before stays with the visit that read it.
    function here(current: Page, at: number) {
        if (at - current.here_at > RETURN_AFTER) {
            if (
                current.visible_since !== null &&
                current.visible_since <= current.here_at
            ) {
                leave()
                reopen(current, at)
            }
            add("view", current.again)
        }
        current.here_at = at
    }

    // The time each part in the window was seen until `at`, counted, and
    // each held until the page shows again
    function endSeeing(current: Page, at: number) {
        for (const [name, since] of current.in_view) {
            if (since !== null) {
                current.seen.set(
                    name,
                    (current.seen.get(name) ?? 0) + at - since
                )
                current.in_view.set(name, null)
            }
        }
    }

    // The slowest of a page's interactions but one of every fifty, its INP
    function slowest(interactions: Map<number, number>) {
        const durations = [...interactions.values()].sort((a, b) => b - a)
        const index = Math.min(
            Math.floor(durations.length / INTERACTIONS_PER_OUTLIER),
            durations.length - 1
        )
        return durations[index]
    }

    // What a leave says it measured since the last: its largest paint, on
    // the page landed on and only once, its worst window of layout shifts,
    // and its slowest interaction
    function vitals(current: Page): EventProperties {
        const properties: EventProperties = {}
        if (current.landing && current.largest_paint !== null) {
            properties.lcp_ms = Math.round(current.largest_paint)
            current.landing = false
        }
        const inp = slowest(current.interactions)
        if (inp !== undefined) {
            properties.inp_ms = Math.round(inp)
        }
        if (measures.shifts) {
            properties.cls = Math.round(current.shifts * 1000) / 1000
        }
        current.interactions = new Map()
        current.shifts = 0
        current.shift_window = null
        return properties
    }

    // The page's leave, once a view or a return to it: how far down it was
    // scrolled, how long it was visible and read since, the parts of it
    // seen and how fast it was
    function leave() {
        if (page === null || !page.open) {
            return
        }
        const at = now()
        const visible_ms =
            page.visible_since === null ? 0 : at - page.visible_since
        endStretch(page, at)
        endSeeing(page, at)
        const properties: EventProperties = {
            scroll: page.deepest,
            visible_ms,
            active_ms: Math.min(page.active_ms, visible_ms)
        }
        if (page.seen.size > 0) {
            properties.sections = sectionsProperty(page.seen)
        }
        add("leave", { ...properties, ...vitals(page) })
        page.open = false
        page.visible_since = null
        page.active_ms = 0
        page.seen = new Map()
    }

    // The burst of clicks going on, ended: a rage click, if it was one
    function endBurst() {
        if (burst_timer !== null) {
            clearTimeout(burst_timer)
            burst_timer = null
        }
        if (burst !== null && burst.clicks >= RAGE_CLICKS) {
            add("rage-click", { ...burst.properties, clicks: burst.clicks })
        }
        burst = null
    }

    function schedule(wait: number) {
        if (timer === null && queue.length + outliving.length > 0) {
            timer = setTimeout(() => {
                timer = null
                queue = queued(outliving, queue)
                outliving = []
                void sendNext()
            }, wait)
        }
    }

    // How long to wait before the next try: longer after each that failed
    function waitAfterFailures() {
        return Math.min(SEND_EVERY * 2 ** failures, LONGEST_WAIT)
    }

    // Whether the banner asks, and the banner told when that changes
    function ask(now_asking: boolean) {
        if (asking !== now_asking) {
            asking = now_asking
            for (const listener of listeners) {
                listener()
            }
        }
    }

    // What a batch's answer means for it: sent, with whether to ask the
    // visitor unless they've answered since it went; refused and dropped
    // (a 4xx, which sending again won't change); or kept for another try
    // (no answer, or a 5xx, while the app's server is down or deploying).
    // The server may have kept a batch whose answer never came, like one
    // sent as the visitor moved to another page: it knows each event by its
    // ID. One sent as the page hid waits on its own (`outliving`): when a
    // hidden page is then left, Chrome fails the request but delivers it all
    // the same, and says the page hid once more, which would send it twice.
    // It goes again only if the page is still there after the wait, or comes
    // back.
    function settle(
        batch: PageEvent[],
        sent: Sent,
        {
            answers_then,
            keepalive
        }: { answers_then: number; keepalive: boolean }
    ) {
        if (sent !== null && sent.status >= 200 && sent.status < 300) {
            failures = 0
            if (answers_then === answer_changes && answers_on_the_way === 0) {
                ask(sent.ask)
            }
        } else if (sent !== null && sent.status >= 400 && sent.status < 500) {
            console.warn(
                "Visitors: the app's server refused the page's events",
                {
                    status: sent.status,
                    events: batch.length
                }
            )
            failures = 0
        } else if (sent === null && keepalive && !visible) {
            failures += 1
            outliving = queued(outliving, batch)
        } else {
            failures += 1
            queue = queued(batch, queue)
        }
        schedule(waitAfterFailures())
    }

    function dropOversized(oversized: PageEvent[]) {
        if (oversized.length > 0) {
            console.warn("Visitors: an event too big to send was dropped", {
                names: oversized.map((event) => event.name)
            })
        }
    }

    // Sends `batch`, and settles it once it's answered
    async function sendBatch(batch: PageEvent[], keepalive: boolean) {
        const answers_then = answer_changes
        const sent = await send(
            { sent_at: now(), events: batch },
            keepalive
        ).catch((error: unknown) => {
            console.debug("Visitors: sending threw", { error })
            return null
        })
        settle(batch, sent, { answers_then, keepalive })
    }

    // Sends the first batch waiting, one call at a time
    async function sendNext() {
        if (sending || queue.length === 0) {
            return
        }
        const { batch, oversized, rest } = takeBatch(queue)
        dropOversized(oversized)
        queue = rest
        if (batch.length === 0) {
            return
        }
        sending = true
        await sendBatch(batch, false)
        sending = false
    }

    // As the page hides, which may be the last the script runs: sends
    // what's waiting with `keepalive`, as much as a browser allows, even
    // while the server's been down, since there may be no later. What
    // can't go stays in memory, and goes if the page comes back.
    function sendAsPageHides() {
        if (timer !== null) {
            clearTimeout(timer)
            timer = null
        }
        let spent = 0
        while (queue.length > 0) {
            const { batch, bytes, oversized, rest } = takeBatch(queue)
            dropOversized(oversized)
            if (batch.length === 0) {
                queue = rest
            } else if (spent + bytes > KEEPALIVE_BYTES) {
                break
            } else {
                spent += bytes
                queue = rest
                void sendBatch(batch, true)
            }
        }
        if (outliving.length > 0) {
            schedule(waitAfterFailures())
        }
    }

    // A page the router resolved: the last one's leave and this one's
    // view, unless only its query or fragment changed
    function navigated(
        path: string,
        title: string,
        {
            viewport = null,
            from = null
        }: { viewport?: Size | null; from?: string | null } = {}
    ) {
        drawing = null
        if (page !== null && page.path === pagePath(path) && from === null) {
            recordHeld()
            return
        }
        endBurst()
        leave()
        view(path, viewProperties(title, { viewport, from }), false)
        recordHeld()
    }

    // The app's own event, checked, about the page now
    function addOwn(name: string, properties: EventProperties) {
        if (!event_name.safeParse(name).success) {
            console.warn(
                "Visitors: an event's name is lowercase words joined by hyphens, at most 64 characters",
                { name }
            )
        } else if (SCRIPT_EVENTS.some((own) => own === name)) {
            console.warn("Visitors: the script sends this event itself", {
                name
            })
        } else if (!event_properties.safeParse(properties).success) {
            console.warn(
                "Visitors: an event's properties are at most 32, each a string of at most 1,000 characters, a number, a boolean or null",
                { name }
            )
        } else {
            add(name, properties)
        }
    }

    // What was said as the page now was drawn, recorded after its view. A
    // page drawn on the way to this one was never viewed, so what was said
    // as it was drawn goes with it.
    function recordHeld() {
        const said = held
        held = []
        for (const { path, name, properties } of said) {
            if (path === page?.path) {
                addOwn(name, properties)
            }
        }
    }

    return {
        /**
         * The page the visitor landed on: its view, with where they came
         * from and what on. Called again, as a dev server's strict mode
         * does, it only catches up with the path.
         */
        begin(
            landing: Landing & {
                path: string
                visible: boolean
                measures?: Measures
            }
        ) {
            if (page !== null) {
                navigated(landing.path, landing.title, {
                    viewport: landing.viewport
                })
                return
            }
            visible = landing.visible
            measures = landing.measures ?? measures
            view(landing.path, landingProperties(landing), true)
        },

        /**
         * The router resolved a page, with this title, in a window this
         * size: the last one's leave and this one's view, unless only its
         * query or fragment changed and its address says it wasn't opened
         * from somewhere (`from`), like a notification.
         */
        navigated,

        /**
         * The router is about to draw the page at this path, and will say
         * it's resolved (`navigated`) once it's drawn: what's said as it's
         * drawn (`track`'s `drawn`) is the new page's, not the last one's.
         */
        drawing(path: string) {
            drawing = pagePath(path)
        },

        /**
         * The visitor typed, pressed, touched or turned the wheel: the page
         * is being read for ACTIVE_FOR from now, while it's showing, and
         * viewed again if they'd been gone (RETURN_AFTER).
         */
        active() {
            if (page !== null && visible && page.open) {
                const at = now()
                here(page, at)
                activeAt(page, at)
            }
        },

        /**
         * The pointer moved or the page scrolled, which happens as a tab is
         * only passed through, or by itself: the page is being read, as
         * `active` has it, but nobody is back by it.
         */
        moved() {
            if (page !== null && visible && page.open) {
                const at = now()
                stillHere(page, at)
                activeAt(page, at)
            }
        },

        /**
         * The parts of the page (`data-section`) in the window now: each
         * with at least half of it in the window, or filling half the
         * window.
         */
        sectionsInView(names: string[]) {
            if (page === null) {
                return
            }
            const at = now()
            const named = new Set(
                names.flatMap((name) => sectionName(name) ?? [])
            )
            for (const [name, since] of page.in_view) {
                if (!named.has(name)) {
                    if (since !== null) {
                        page.seen.set(
                            name,
                            (page.seen.get(name) ?? 0) + at - since
                        )
                    }
                    page.in_view.delete(name)
                }
            }
            for (const name of named) {
                if (!page.in_view.has(name)) {
                    const showing = visible && page.open
                    page.in_view.set(name, showing ? at : null)
                    if (showing) {
                        page.seen.set(name, page.seen.get(name) ?? 0)
                    }
                }
            }
        },

        /**
         * The page landed on painted its largest part this many
         * milliseconds after it began loading: its LCP so far.
         */
        painted(milliseconds: number) {
            if (page?.landing && Number.isFinite(milliseconds)) {
                page.largest_paint = milliseconds
            }
        },

        /**
         * The layout shifted by `value`, `at` milliseconds into the page's
         * life, by the browser's clock: counted into its CLS unless the
         * visitor had just done something, which moves the page by design.
         */
        shifted(value: number, at: number, after_input: boolean) {
            if (page === null || after_input || !Number.isFinite(value)) {
                return
            }
            const open = page.shift_window
            if (
                open !== null &&
                at - open.last < SHIFT_GAP &&
                at - open.began < SHIFT_WINDOW
            ) {
                open.total += value
                open.last = at
            } else {
                page.shift_window = { total: value, began: at, last: at }
            }
            page.shifts = Math.max(page.shifts, page.shift_window?.total ?? 0)
        },

        /**
         * An interaction, a click, a tap or a key, by its ID, took this
         * many milliseconds to show its result: counted into the page's INP.
         */
        interacted(id: number, milliseconds: number) {
            if (page !== null && id > 0 && Number.isFinite(milliseconds)) {
                page.interactions.set(
                    id,
                    Math.max(page.interactions.get(id) ?? 0, milliseconds)
                )
            }
        },

        /** How far down the page is scrolled now, 0 to 100. */
        scrolled(percent: number) {
            if (page !== null) {
                page.deepest = Math.max(
                    page.deepest,
                    Math.min(Math.max(Math.round(percent), 0), 100)
                )
            }
        },

        /** The page hid: its leave, and what's waiting sent. */
        hidden() {
            visible = false
            endBurst()
            leave()
            if (page !== null) {
                stillHere(page, now())
            }
            sendAsPageHides()
        },

        /** The page came back: it's open again, and visible from now. */
        shown() {
            if (visible) {
                return
            }
            visible = true
            // What it heard no answer to goes with whatever's sent next,
            // though they leave again before the wait is over
            queue = queued(outliving, queue)
            outliving = []
            if (page !== null) {
                reopen(page, now())
            }
            schedule(SEND_EVERY)
        },

        /**
         * A click on a link, a button, a menu's item, a tab, a switch, a
         * checkbox or anything named with `data-track`.
         */
        clicked(element: ClickedElement, page_url: string) {
            if (page !== null) {
                here(page, now())
            }
            add("click", clickProperties(element, page_url))
        },

        /**
         * A press anywhere on the page, clickable or not: three or more in
         * one place, each within BURST_GAP of the last, are one rage click,
         * sent once the burst ends.
         */
        pressed(press: Press, page_url: string) {
            if (page === null) {
                return
            }
            const at = now()
            if (
                burst !== null &&
                at - burst.last <= BURST_GAP &&
                Math.hypot(
                    press.screen_x - burst.x,
                    press.screen_y - burst.y
                ) <= BURST_REACH
            ) {
                burst.clicks += 1
                burst.last = at
            } else {
                endBurst()
                burst = {
                    x: press.screen_x,
                    y: press.screen_y,
                    last: at,
                    clicks: 1,
                    properties: clickProperties(press.element, page_url)
                }
            }
            if (burst_timer !== null) {
                clearTimeout(burst_timer)
            }
            burst_timer = setTimeout(() => {
                burst_timer = null
                endBurst()
            }, BURST_GAP)
        },

        /**
         * Clicks on what looks clickable that did nothing within a second:
         * nothing on the page changed, it went nowhere, and nothing else
         * took the focus. `clicks` is how many there were in that second.
         */
        deadClicked(element: ClickedElement, page_url: string, clicks: number) {
            if (page !== null) {
                add("dead-click", {
                    ...clickProperties(element, page_url),
                    clicks
                })
            }
        },

        /** An error on the page: the first ten of each page's. */
        failed(error: PageError) {
            if (page !== null && page.errors >= ERRORS_A_PAGE) {
                return
            }
            if (page !== null) {
                page.errors += 1
            }
            add("error", errorProperties(error))
        },

        /**
         * The app's own event (index.ts's `track`). One said as a page is
         * `drawn` waits for that page's view, and is that page's.
         */
        track(
            name: string,
            properties: EventProperties,
            { drawn = false }: { drawn?: boolean } = {}
        ) {
            if (drawn && drawing !== null) {
                held.push({ path: drawing, name, properties })
            } else {
                addOwn(name, properties)
            }
        },

        /**
         * The visitor's answer to the banner, which hides it at once and
         * goes to the server, which keeps it in a cookie. Should the
         * server not keep it, the next batch's answer asks again.
         */
        answer(consent: VisitorConsent) {
            answer_changes += 1
            answers_on_the_way += 1
            ask(false)
            void sendConsent(consent)
                .catch((error: unknown) => {
                    console.debug("Visitors: sending the answer threw", {
                        error
                    })
                    return false
                })
                .then(() => {
                    answer_changes += 1
                    answers_on_the_way -= 1
                })
        },

        /** Whether the banner asks the visitor now. */
        asking() {
            return asking
        },

        /**
         * Calls `listener` when whether the banner asks changes; answers
         * how to stop.
         */
        onAskingChange(listener: () => void) {
            listeners.add(listener)
            return () => {
                listeners.delete(listener)
            }
        },

        /** Stops the timers, as a test's end does. */
        stop() {
            if (timer !== null) {
                clearTimeout(timer)
                timer = null
            }
            if (burst_timer !== null) {
                clearTimeout(burst_timer)
                burst_timer = null
            }
        }
    }
}
