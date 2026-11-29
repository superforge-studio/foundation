import type { VisitorConsent } from "@/utilities/schemas/visits"
import { CAMPAIGN_PARAMETER, CLICK_IDS } from "./describe"

// Meta's pixel, for a copy whose settings name one (`meta_pixel_id`,
// utilities/settings/): Meta's own script, loaded only for a visitor the
// site remembers, as its server says, and told only the pages they view and
// what the app names with `metaEvent()` (index.ts), never on a private
// screen or while the page's address holds more than a campaign's tags. It
// touches no page itself, only what it's handed, so its tests run in Node;
// browser.ts wires it to the page. README.md here, "Meta's pixel", has the
// rules.

/**
 * Meta's standard events the app may send, beside the page views the
 * pixel sends itself: the ones a business's site has, like `Lead` for an
 * email given and `Schedule` for a call booked.
 */
export const META_EVENTS = [
    "Lead",
    "Schedule",
    "Contact",
    "CompleteRegistration",
    "SubmitApplication",
    "Subscribe",
    "StartTrial",
    "InitiateCheckout",
    "Purchase"
] as const

export type MetaEvent = (typeof META_EVENTS)[number]

/**
 * What an event may say beside its name: Meta's own parameters, which name
 * what it was for and what it was worth, never who someone is.
 */
export type MetaParameters = {
    content_name?: string
    content_category?: string
    value?: number
    currency?: string
}

/** Meta's script's one function, `fbq`, as the pixel calls it. */
export type MetaCall = (...args: unknown[]) => void

/** What the pixel is handed, so its tests hand it their own. */
export type MetaPage = {
    /**
     * Whether the site's server remembers this browser
     * (`GET /api/visits/remembered`), or null when it didn't answer
     */
    askRemembered: () => Promise<boolean | null>
    /** Loads Meta's script for the pixel `id`, once, and answers `fbq` */
    install: (id: string) => MetaCall
    /** Whether Meta may see the page now: its address, and what's on it */
    plain: () => boolean
}

/** The most of the app's events kept while the server is asked. */
const MOST_WAITING = 20

export type MetaPixel = ReturnType<typeof metaPixel>

/**
 * The pixel `id` for the page's life. Silent until the server says it
 * remembers the browser, or the visitor accepts the banner, and silent
 * again once they decline. Meta's script loads with the first page or
 * event it may see, so a private screen landed on never loads it.
 */
export function metaPixel(id: string, page: MetaPage) {
    // Until the server answers, then whether it may run, as the latest
    // answer, the server's or the visitor's, says
    let state: "unasked" | "deciding" | "on" | "off" = "unasked"
    let fbq: MetaCall | null = null
    let waiting: [MetaEvent, MetaParameters][] = []

    // Calls Meta's script, loading it the first time, if Meta may see the
    // page: answers whether it was called
    function call(...args: unknown[]) {
        if (!page.plain()) {
            return false
        }
        fbq ??= page.install(id)
        fbq(...args)
        return true
    }

    function viewed() {
        if (state === "on") {
            call("track", "PageView")
        }
    }

    function send(name: MetaEvent, parameters: MetaParameters) {
        call("track", name, parameters)
    }

    function turnOn() {
        if (state === "on") {
            return
        }
        // Granted again, once revoked on this page
        if (fbq !== null) {
            fbq("consent", "grant")
        }
        state = "on"
        viewed()
        for (const [name, parameters] of waiting) {
            send(name, parameters)
        }
        waiting = []
    }

    function turnOff() {
        if (state === "on" && fbq !== null) {
            fbq("consent", "revoke")
        }
        state = "off"
        waiting = []
    }

    return {
        /**
         * The page the visitor landed on: asks the server, once, whether it
         * remembers them, and sends its view if it does. Called again, as a
         * dev server's strict mode does, it does nothing.
         */
        begin() {
            if (state !== "unasked") {
                return
            }
            state = "deciding"
            void page
                .askRemembered()
                .catch(() => null)
                .then((remembered) => {
                    // The visitor answered the banner while it was asked,
                    // which their answer decides
                    if (state !== "deciding") {
                        return
                    } else if (remembered === true) {
                        turnOn()
                    } else {
                        turnOff()
                    }
                })
        },

        /** The router resolved a new page: its view. */
        navigated: viewed,

        /**
         * The app's own event, Meta's `name` for it: sent once the pixel may
         * run, if Meta may see the page then, and dropped if it may not.
         */
        event(name: MetaEvent, parameters: MetaParameters) {
            if (state === "on") {
                send(name, parameters)
            } else if (state === "deciding" && waiting.length < MOST_WAITING) {
                waiting.push([name, parameters])
            }
        },

        /**
         * The visitor's answer to the banner: accepting lets the pixel run,
         * as the site remembers them from then, and declining stops it.
         */
        answered(consent: VisitorConsent) {
            if (consent === "given") {
                turnOn()
            } else {
                turnOff()
            }
        },

        /** Whether the pixel runs now: for the tests. */
        running() {
            return state === "on"
        }
    }
}

/**
 * Whether Meta may see a page at `url`: only when its query holds nothing
 * but a campaign's `utm_` tags and the ad networks' click IDs, none with an
 * email address in it, and its fragment is empty or names an element on
 * the page (`anchored`), since Meta's script sends the whole address, and
 * a link's token rides in a fragment (/login#<token>).
 */
export function plainAddress(url: URL, anchored: (id: string) => boolean) {
    for (const [name, value] of url.searchParams) {
        const tag =
            CAMPAIGN_PARAMETER.test(name) || CLICK_IDS.some((id) => id === name)
        if (!tag || value.includes("@")) {
            return false
        }
    }
    const fragment = url.hash.slice(1)
    if (fragment === "") {
        return true
    }
    try {
        return anchored(decodeURIComponent(fragment))
    } catch {
        // Not a fragment any element could be named by
        return false
    }
}
