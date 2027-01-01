import { client } from "@/backend/client"
import {
    type ClickedElement,
    type ClickPlace,
    openedFrom,
    type PageError,
    rejectionError
} from "./describe"
import type { Recorder, Send, SendConsent } from "./record"

// The recorder (record.ts) wired to the page and the router: the router's
// pages, the scrolling, the page hiding and coming back, what the visitor
// does, the parts of the page in the window, how fast it was, the clicks
// and the errors, and the calls to the app's own /api/visits, which keeps
// them (backend/visits/). Only ever runs in a browser, from index.ts's
// `startVisitors`, which an effect calls, so never in the prerender.

/**
 * The router, as far as the script needs it: when it's about to draw a
 * page, and when it's resolved one.
 */
export type VisitorsRouter = {
    subscribe(
        type: "onBeforeRouteMount" | "onResolved",
        listener: (event: {
            toLocation: { pathname: string; href: string }
        }) => void
    ): () => void
}

/**
 * What a click is counted on: the closest of these to what was clicked. A
 * menu's item, a tab, a choice in a list, a switch and a checkbox are
 * drawn as a `div` or a `button` with their role, as Base UI draws them.
 */
export const CLICKABLE = [
    "a",
    "button",
    "[role=button]",
    "[role=link]",
    "[role=menuitem]",
    "[role=menuitemcheckbox]",
    "[role=menuitemradio]",
    "[role=tab]",
    "[role=option]",
    "[role=switch]",
    "[role=checkbox]",
    "[data-track]"
].join(", ")

/** A form's fields, whose text is never kept, here or in a comment's. */
export const FIELDS = "input, textarea, select, [contenteditable]"

/** How long a click on what looks clickable has to do something. */
const DEAD_AFTER = 1000

/** The most clicks watched at once for whether they did anything. */
const WATCHED_AT_ONCE = 5

/** How often moving the pointer tells the recorder the page is being read. */
const POINTER_EVERY = 1000

// When a part of the page is in view: half of the part, or half the
// window, which a part taller than two windows can only ever fill.
// Checked every 5% of the part, so a tall one is caught.
const SECTION_THRESHOLDS = Array.from({ length: 21 }, (_, index) => index / 20)

/**
 * Sends a batch to the app's own /api/visits, as JSON, with the site's
 * cookies, as any call to its API goes: never to another site, and never
 * with `navigator.sendBeacon`, which ad blockers refuse.
 */
export const sendBatch: Send = async (batch, keepalive) => {
    try {
        const response = await client.api.visits.$post(
            { json: batch },
            { init: { keepalive } }
        )
        if (response.status === 200) {
            const { ask } = await response.json()
            return { status: response.status, ask }
        } else {
            return { status: response.status, ask: false }
        }
    } catch (error) {
        // Offline, or an answer the page can't read
        console.debug("Visitors: the app's server didn't answer", { error })
        return null
    }
}

/** Sends the visitor's answer to the banner to /api/visits/consent. */
export const sendConsent: SendConsent = async (consent) => {
    try {
        const response = await client.api.visits.consent.$post({
            json: { consent }
        })
        if (response.ok) {
            return true
        } else {
            console.warn("Visitors: the app's server didn't keep the answer", {
                status: response.status
            })
            return false
        }
    } catch (error) {
        console.warn("Visitors: the app's server didn't answer", { error })
        return false
    }
}

/**
 * Wires `visitors` to this page, and records the page it landed on.
 * Answers how to unwire it.
 */
export function listen(visitors: Recorder, router: VisitorsRouter) {
    visitors.begin({
        path: window.location.pathname,
        url: window.location.href,
        referrer: document.referrer,
        title: document.title,
        screen: screenSize(),
        viewport: viewportSize(),
        language: navigator.language,
        visible: document.visibilityState === "visible",
        measures: { shifts: supports("layout-shift") }
    })

    let frame = 0
    // How far down the page is scrolled, once per frame at most
    function measure() {
        if (frame === 0) {
            frame = requestAnimationFrame(() => {
                frame = 0
                visitors.scrolled(scrollDepth())
            })
        }
    }
    measure()

    // The pointer moved: the page is being read, told at most once a second
    let pointer_moved = 0
    function moved() {
        const at = Date.now()
        if (at - pointer_moved >= POINTER_EVERY) {
            pointer_moved = at
            visitors.moved()
        }
    }

    // A page's effects run as it's drawn, before the router says it's
    // resolved, so the recorder is told whose they are first
    const stopDrawing = router.subscribe("onBeforeRouteMount", (event) => {
        guarded(() => visitors.drawing(event.toLocation.pathname))
    })

    // Once the router has drawn the page, so its title is the new one's.
    // Opened from somewhere, like a notification (`?from=push`), it's a
    // view of its own, even of the page already showing.
    let last_url = window.location.href
    const unsubscribe = router.subscribe("onResolved", (event) => {
        guarded(() => {
            const url = new URL(event.toLocation.href, window.location.origin)
            const before = new URL(last_url)
            const from = openedFrom(url.href)
            const fresh =
                from !== null &&
                (openedFrom(before.href) !== from ||
                    before.pathname !== url.pathname)
            last_url = url.href
            visitors.navigated(event.toLocation.pathname, document.title, {
                viewport: viewportSize(),
                from: fresh ? from : null
            })
            measure()
        })
    })

    const watches = deadClickWatches(visitors)
    const stopSections = sectionsInView(visitors)
    const stopVitals = measureVitals(visitors)
    const active = () => visitors.active()
    // A key with Ctrl, Command or Alt is often the one that leaves the tab
    const typed = (event: Event) => {
        if (
            event instanceof KeyboardEvent &&
            (event.ctrlKey || event.metaKey || event.altKey)
        ) {
            visitors.moved()
        } else {
            visitors.active()
        }
    }

    const listeners: [EventTarget, string, (event: Event) => void][] = [
        [window, "scroll", measure],
        // Which a page can do by itself: a person's own scroll comes with a
        // wheel, a touch, a press or a key
        [window, "scroll", () => visitors.moved()],
        [window, "keydown", typed],
        [window, "pointerdown", active],
        [window, "wheel", active],
        [window, "touchstart", active],
        [window, "pointermove", moved],
        [
            document,
            "visibilitychange",
            () => {
                if (document.visibilityState === "hidden") {
                    visitors.hidden()
                } else {
                    visitors.shown()
                }
            }
        ],
        [window, "pagehide", () => visitors.hidden()],
        [
            window,
            "pageshow",
            (event) => {
                // Back from the browser's cache, as it was left
                if (event instanceof PageTransitionEvent && event.persisted) {
                    visitors.shown()
                }
            }
        ],
        [document, "click", (event) => clicked(visitors, watches, event)],
        [window, "error", (event) => failed(visitors, event)],
        [
            window,
            "unhandledrejection",
            (event) => {
                if (event instanceof PromiseRejectionEvent) {
                    visitors.failed(rejectionError(event.reason))
                }
            }
        ]
    ]
    // Each wrapped, so the script never breaks the page, nor reports its
    // own error as the page's
    const wired = listeners.map(([target, type, listener]) => {
        const handler = (event: Event) => guarded(() => listener(event))
        target.addEventListener(type, handler, { capture: true, passive: true })
        return () =>
            target.removeEventListener(type, handler, { capture: true })
    })

    return () => {
        stopDrawing()
        unsubscribe()
        for (const unwire of wired) {
            unwire()
        }
        watches.stop()
        stopSections()
        stopVitals()
        cancelAnimationFrame(frame)
        frame = 0
    }
}

// Runs `run`, logging what it throws rather than letting it reach the page
function guarded(run: () => void) {
    try {
        run()
    } catch (error) {
        console.debug("Visitors: a listener threw", { error })
    }
}

// The screen's size in CSS pixels, or null where the browser won't say
function screenSize() {
    const { width, height } = window.screen
    if (width > 0 && height > 0) {
        return { width, height }
    } else {
        return null
    }
}

// The window's size in CSS pixels, which the page is laid out in, or null
// where the browser won't say
function viewportSize() {
    const { innerWidth: width, innerHeight: height } = window
    if (width > 0 && height > 0) {
        return { width, height }
    } else {
        return null
    }
}

// How far down the page the bottom of the window is, 0 to 100: all of it
// for a page that doesn't scroll
function scrollDepth() {
    const height = document.documentElement.scrollHeight
    if (height <= 0) {
        return 100
    } else {
        return ((window.scrollY + window.innerHeight) / height) * 100
    }
}

// Whether the browser measures this type of performance entry
function supports(type: string) {
    return (
        typeof PerformanceObserver !== "undefined" &&
        (PerformanceObserver.supportedEntryTypes ?? []).includes(type)
    )
}

// Whether the page is a dashboard's, which shows people's names and the
// business's own data, rather than a public one: one with `data-private`
// anywhere on it
function onDashboard() {
    return document.querySelector("[data-private]") !== null
}

// The part of the page (`data-section`) an element is in, or null
function sectionOf(element: Element) {
    return (
        element.closest("[data-section]")?.getAttribute("data-section") ?? null
    )
}

// Where on a public page a pointer clicked, as a percentage of the page's
// width and height, and the window's size; null on a dashboard, or for a
// click from the keyboard, which has no place
function placeOf(event: MouseEvent): ClickPlace | null {
    const viewport = viewportSize()
    const { scrollWidth, scrollHeight } = document.documentElement
    if (
        event.detail === 0 ||
        viewport === null ||
        scrollWidth <= 0 ||
        scrollHeight <= 0 ||
        onDashboard()
    ) {
        return null
    }
    return {
        x: (event.pageX / scrollWidth) * 100,
        y: (event.pageY / scrollHeight) * 100,
        viewport
    }
}

// A link, a button or another clickable as the recorder takes it: what it
// is, never what's typed in a field
function describeClickable(
    element: Element,
    place: ClickPlace | null
): ClickedElement {
    const tag = element.tagName.toLowerCase()
    return {
        tag,
        name: element.getAttribute("data-track"),
        label: element.getAttribute("aria-label"),
        text: element.textContent ?? "",
        href: tag === "a" ? element.getAttribute("href") : null,
        private:
            element.matches(FIELDS) ||
            element.closest("[data-private]") !== null,
        section: sectionOf(element),
        place
    }
}

// Anything else clicked, like a picture or a heading: only its tag, and
// where, never its text
function describeElement(
    element: Element,
    place: ClickPlace | null
): ClickedElement {
    return {
        tag: element.tagName.toLowerCase(),
        name: null,
        label: null,
        text: "",
        href: null,
        private: true,
        section: sectionOf(element),
        place
    }
}

// A click: counted when it's on a link, a button, a menu's item, a tab or
// anything named with `data-track`; looked at for bursts wherever it is;
// and watched, when what it's on looks clickable, for whether it did
// anything
function clicked(visitors: Recorder, watches: DeadClickWatches, event: Event) {
    if (!(event.target instanceof Element)) {
        return
    }
    // Not the visitor's, like the toolbar the logged-in see
    if (event.target.closest("[data-untracked]") !== null) {
        return
    }
    const place = event instanceof MouseEvent ? placeOf(event) : null
    const clickable = event.target.closest(CLICKABLE)
    const described =
        clickable === null
            ? describeElement(event.target, place)
            : describeClickable(clickable, place)
    if (clickable !== null) {
        visitors.clicked(described, window.location.href)
    }
    // From a pointer, not the keyboard, which can't rage, and not opening
    // a new tab or window, which leaves this one as it was
    if (event instanceof MouseEvent && event.detail > 0) {
        visitors.pressed(
            {
                screen_x: event.clientX,
                screen_y: event.clientY,
                element: described
            },
            window.location.href
        )
        const looked = looksClickable(event.target, clickable)
        if (
            looked !== null &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey
        ) {
            watches.watch(looked, described)
        }
    }
}

// What a click was on that looks clickable, or null: a button, a menu's
// item or anything else clickable but a link that goes somewhere or a
// field; or else something drawn with a pointer for its cursor, or a
// picture, which a visitor expects to open
function looksClickable(target: Element, clickable: Element | null) {
    if (clickable !== null) {
        const href = clickable.getAttribute("href")
        const goes =
            clickable.tagName === "A" &&
            href !== null &&
            href !== "" &&
            !href.startsWith("#")
        if (
            goes ||
            clickable.matches(FIELDS) ||
            clickable.hasAttribute("download")
        ) {
            return null
        } else {
            return clickable
        }
    } else if (target.closest(`label, summary, ${FIELDS}`) !== null) {
        return null
    } else if (target.matches("img, picture, video, svg")) {
        return target.closest("picture") ?? target
    } else if (getComputedStyle(target).cursor === "pointer") {
        return target
    } else {
        return null
    }
}

// A click being watched for whether it did anything
type Watch = {
    element: Element
    described: ClickedElement
    clicks: number
    url: string
    focused: Element | null
    changed: boolean
}

type DeadClickWatches = ReturnType<typeof deadClickWatches>

// The clicks being watched, a second each. One did nothing, a dead click,
// when in that second nothing on the page changed but the element's own
// `data-` state, like being pressed, the address stayed the same, nothing
// else took the focus, the window kept it, and no field said it was
// invalid. More clicks on it in that second are counted into it.
function deadClickWatches(visitors: Recorder) {
    let watches: Watch[] = []
    const timers = new Set<ReturnType<typeof setTimeout>>()

    // Whether a change on the page is one the click made, as far as the
    // page can tell: anything but the toolbar's, and the element's own
    // state for styling, which pressing it changes
    function changedFor(watch: Watch, record: MutationRecord) {
        if (
            record.target instanceof Element &&
            record.target.closest("[data-untracked]") !== null
        ) {
            return false
        }
        return !(
            record.type === "attributes" &&
            (record.attributeName ?? "").startsWith("data-") &&
            (record.target === watch.element ||
                record.target.contains(watch.element))
        )
    }

    const observer =
        typeof MutationObserver === "undefined"
            ? null
            : new MutationObserver((records) =>
                  guarded(() => {
                      for (const watch of watches) {
                          if (
                              records.some((record) =>
                                  changedFor(watch, record)
                              )
                          ) {
                              watch.changed = true
                          }
                      }
                  })
              )

    // Something else happening while a click is watched counts as its
    // doing something: but the focus moving to what was clicked
    function happened(event: Event) {
        guarded(() => {
            for (const watch of watches) {
                if (
                    event.type !== "focusin" ||
                    !(event.target instanceof Node) ||
                    !watch.element.contains(event.target)
                ) {
                    watch.changed = true
                }
            }
        })
    }
    const signs: [EventTarget, string][] = [
        [document, "focusin"],
        [document, "invalid"],
        [window, "blur"],
        [window, "popstate"],
        [window, "hashchange"]
    ]

    function unwatchAll() {
        observer?.disconnect()
        for (const [target, type] of signs) {
            target.removeEventListener(type, happened, { capture: true })
        }
    }

    function settle(watch: Watch) {
        watches = watches.filter((each) => each !== watch)
        if (watches.length === 0) {
            unwatchAll()
        }
        const focused = document.activeElement
        const dead =
            !watch.changed &&
            window.location.href === watch.url &&
            (focused === watch.focused ||
                (focused !== null && watch.element.contains(focused)))
        if (dead && watch.element.isConnected) {
            visitors.deadClicked(watch.described, watch.url, watch.clicks)
        }
    }

    return {
        /** Watches a click on `element` for a second. */
        watch(element: Element, described: ClickedElement) {
            const already = watches.find((each) => each.element === element)
            if (already !== undefined) {
                already.clicks += 1
                return
            }
            if (observer === null || watches.length >= WATCHED_AT_ONCE) {
                return
            }
            if (watches.length === 0) {
                observer.observe(document.documentElement, {
                    subtree: true,
                    childList: true,
                    attributes: true,
                    characterData: true
                })
                for (const [target, type] of signs) {
                    target.addEventListener(type, happened, {
                        capture: true,
                        passive: true
                    })
                }
            }
            const watch: Watch = {
                element,
                described,
                clicks: 1,
                url: window.location.href,
                focused: document.activeElement,
                changed: false
            }
            watches.push(watch)
            const timer = setTimeout(() => {
                timers.delete(timer)
                guarded(() => settle(watch))
            }, DEAD_AFTER)
            timers.add(timer)
        },

        /** Stops watching, as the page's script is unwired. */
        stop() {
            for (const timer of timers) {
                clearTimeout(timer)
            }
            timers.clear()
            watches = []
            unwatchAll()
        }
    }
}

// The parts of the page (`data-section`) in the window, told to the
// recorder as they come and go, and looked for again as the page changes.
// Answers how to stop.
function sectionsInView(visitors: Recorder) {
    if (
        typeof IntersectionObserver === "undefined" ||
        typeof MutationObserver === "undefined"
    ) {
        return () => {}
    }
    const in_view = new Map<Element, boolean>()
    function report() {
        visitors.sectionsInView(
            [...in_view]
                .filter(([element, seen]) => seen && element.isConnected)
                .map(([element]) => element.getAttribute("data-section") ?? "")
        )
    }
    const intersections = new IntersectionObserver(
        (entries) =>
            guarded(() => {
                for (const entry of entries) {
                    in_view.set(
                        entry.target,
                        entry.isIntersecting &&
                            (entry.intersectionRatio >= 0.5 ||
                                entry.intersectionRect.height >=
                                    window.innerHeight / 2)
                    )
                }
                report()
            }),
        { threshold: SECTION_THRESHOLDS }
    )
    let frame = 0
    // The parts on the page now, each watched
    function scan() {
        frame = 0
        const parts = new Set(document.querySelectorAll("[data-section]"))
        let gone = false
        for (const element of in_view.keys()) {
            if (!parts.has(element)) {
                intersections.unobserve(element)
                in_view.delete(element)
                gone = true
            }
        }
        for (const element of parts) {
            if (!in_view.has(element)) {
                in_view.set(element, false)
                intersections.observe(element)
            }
        }
        if (gone) {
            report()
        }
    }
    // Looked for again as the page changes, once a frame at most
    const mutations = new MutationObserver(() => {
        if (frame === 0) {
            frame = requestAnimationFrame(() => guarded(scan))
        }
    })
    mutations.observe(document.body, { childList: true, subtree: true })
    scan()
    return () => {
        cancelAnimationFrame(frame)
        mutations.disconnect()
        intersections.disconnect()
    }
}

// A performance entry's number, read by name, since a browser's newer
// entries aren't all in TypeScript's DOM types
function numberOf(entry: PerformanceEntry, name: string) {
    const value: unknown = Reflect.get(entry, name)
    return typeof value === "number" ? value : null
}

// How fast the page is, as Google's web vitals measure it, where the
// browser can: the largest paint as the page landed (LCP), how much its
// layout moved by itself (CLS), and how long its interactions took to
// show their result (INP). Answers how to stop.
function measureVitals(visitors: Recorder) {
    const observers: PerformanceObserver[] = []
    function observe(
        type: string,
        each: (entry: PerformanceEntry) => void,
        options: Record<string, unknown> = {}
    ) {
        if (!supports(type)) {
            return
        }
        const observer = new PerformanceObserver((list) =>
            guarded(() => {
                for (const entry of list.getEntries()) {
                    each(entry)
                }
            })
        )
        try {
            observer.observe({ type, buffered: true, ...options })
            observers.push(observer)
        } catch (error) {
            console.debug("Visitors: the page can't be measured", {
                type,
                error
            })
        }
    }
    observe("largest-contentful-paint", (entry) =>
        visitors.painted(entry.startTime)
    )
    observe("layout-shift", (entry) => {
        const value = numberOf(entry, "value")
        if (value !== null) {
            visitors.shifted(
                value,
                entry.startTime,
                Reflect.get(entry, "hadRecentInput") === true
            )
        }
    })
    observe(
        "event",
        (entry) => {
            const id = numberOf(entry, "interactionId")
            if (id !== null) {
                visitors.interacted(id, entry.duration)
            }
        },
        { durationThreshold: 40 }
    )
    return () => {
        for (const observer of observers) {
            observer.disconnect()
        }
    }
}

// What each kind of file that didn't load is called
const RESOURCES: Record<string, string> = {
    img: "An image didn't load",
    script: "A script didn't load",
    link: "A stylesheet didn't load",
    video: "A video didn't load",
    audio: "A sound didn't load",
    source: "A video didn't load",
    iframe: "A frame didn't load"
}

// An error on the page: an uncaught one, or a picture, a script or a
// stylesheet that didn't load, which reaches the window as a plain event
// on what didn't load
function failed(visitors: Recorder, event: Event) {
    if (event instanceof ErrorEvent) {
        visitors.failed({
            kind: "error",
            message: event.message,
            source: event.filename === "" ? null : event.filename,
            line: event.lineno === 0 ? null : event.lineno,
            column: event.colno === 0 ? null : event.colno
        })
    } else if (event.target instanceof Element) {
        const message = RESOURCES[event.target.tagName.toLowerCase()]
        const source =
            event.target.getAttribute("src") ??
            event.target.getAttribute("href")
        if (message !== undefined) {
            const error: PageError = {
                kind: "resource",
                message,
                source:
                    source === null
                        ? null
                        : new URL(source, window.location.href).href,
                line: null,
                column: null
            }
            visitors.failed(error)
        }
    }
}
