import type { EventProperties } from "@/utilities/schemas/events"
import type { VisitorConsent } from "@/utilities/schemas/visits"
import { SETTINGS } from "@/utilities/settings"
import { listen, sendBatch, sendConsent, type VisitorsRouter } from "./browser"
import {
    type MetaEvent,
    type MetaParameters,
    type MetaPixel,
    metaPixel
} from "./meta"
import {
    askRemembered,
    installMeta,
    listenForMeta,
    metaMaySee
} from "./meta-browser"
import { type Recorder, recorder } from "./record"

// What visitors view, click and run into on the site's pages, sent to the
// app's own /api/visits, whose server keeps them in the app's own database
// (backend/visits/). README.md here has what's recorded, what never is,
// and how a visitor is remembered and asked. Nothing is kept
// on the device by this script, and everything here does nothing in the
// prerender, so a page can call it anywhere. Meta's pixel, for a copy whose
// settings name one, runs beside it, for the visitors the site remembers
// (meta.ts, and README.md, "Meta's pixel").

export type { VisitorsRouter } from "./browser"
export type { MetaEvent, MetaParameters } from "./meta"

let running: Recorder | undefined

// The page's recorder, made the first time it's needed in a browser, or
// null on the server
function visitors() {
    if (typeof window === "undefined") {
        return null
    }
    running ??= recorder({ now: Date.now, send: sendBatch, sendConsent })
    return running
}

let meta: MetaPixel | null | undefined

// The page's Meta pixel, made the first time it's needed in a browser, or
// null on the server and when the settings name none
function metaOfPage() {
    if (typeof window === "undefined") {
        return null
    }
    if (meta === undefined) {
        const id = SETTINGS.meta_pixel_id
        meta =
            id === null
                ? null
                : metaPixel(id, {
                      askRemembered,
                      install: installMeta,
                      plain: metaMaySee
                  })
    }
    return meta
}

/**
 * Starts recording the page: the one it landed on, each one the router
 * resolves after it, and the scrolling, clicks and errors on them. Answers
 * how to stop, for an effect's cleanup: the root route calls it from one,
 * which never runs in the prerender.
 */
export function startVisitors(router: VisitorsRouter): () => void {
    const started = visitors()
    if (started === null) {
        return () => {}
    }
    const stop = listen(started, router)
    const pixel = metaOfPage()
    if (pixel === null) {
        return stop
    } else {
        const stopMeta = listenForMeta(pixel, router)
        return () => {
            stop()
            stopMeta()
        }
    }
}

/**
 * Records the app's own event, like `track("booked-a-call", { plan:
 * "monthly" })`: its name in lowercase words joined by hyphens, and at
 * most 32 flat properties. What must count even when the page can't send
 * it, like a payment, the server records itself (`recordEvents` in
 * backend/visits/record.ts).
 */
export function track(name: string, properties: EventProperties = {}) {
    visitors()?.track(name, properties)
}

/**
 * The visitor's answer to the consent banner, which hides it and goes to
 * the server, which keeps it in a cookie.
 */
export function answerConsent(consent: VisitorConsent) {
    visitors()?.answer(consent)
    metaOfPage()?.answered(consent)
}

/**
 * Tells Meta's pixel, when the settings name one, what the visitor just
 * did, by Meta's own name for it: `metaEvent("Lead")` for an email given,
 * `metaEvent("Schedule")` for a call booked, beside the app's own event
 * for it (`track()`), which is the site's record. It's sent only for a
 * visitor the site remembers, and never says who they are: no name, email
 * or phone number in its parameters.
 */
export function metaEvent(name: MetaEvent, parameters: MetaParameters = {}) {
    metaOfPage()?.event(name, parameters)
}

/** Whether the consent banner asks this visitor now. */
export function askingConsent() {
    return visitors()?.asking() ?? false
}

/** Calls `listener` when whether the banner asks changes; answers how to stop. */
export function onAskingChange(listener: () => void): () => void {
    return visitors()?.onAskingChange(listener) ?? (() => {})
}
