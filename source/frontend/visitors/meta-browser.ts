import { client } from "@/backend/client"
import type { VisitorsRouter } from "./browser"
import { type MetaCall, type MetaPixel, plainAddress } from "./meta"

// Meta's pixel (meta.ts) wired to the page and the router: the server's
// answer whether it remembers the browser, Meta's script, loaded once with
// what it would collect by itself turned off, and a view for each page the
// router resolves. Only ever runs in a browser, from index.ts's
// `startVisitors`, which an effect calls, so never in the prerender.

/** Meta's script, which defines `fbq` once it loads. */
const META_SCRIPT = "https://connect.facebook.net/en_US/fbevents.js"

/**
 * `fbq` as Meta's snippet makes it before the script loads: a function
 * that queues each call, which the script takes over (`callMethod`), and
 * what the script reads of it.
 */
type MetaFunction = MetaCall & {
    callMethod?: (...args: unknown[]) => void
    queue: unknown[]
    push?: MetaFunction
    loaded: boolean
    version: string
    disablePushState?: boolean
}

declare global {
    interface Window {
        fbq?: MetaFunction
        _fbq?: MetaFunction
    }
}

/**
 * Asks the app's own /api/visits/remembered whether the site remembers
 * this browser: null when it didn't answer, so the pixel stays silent.
 */
export async function askRemembered() {
    try {
        const response = await client.api.visits.remembered.$get()
        if (response.ok) {
            const { remembered } = await response.json()
            return remembered
        } else {
            return null
        }
    } catch (error) {
        console.debug(
            "Visitors: the app's server didn't say who it remembers",
            {
                error
            }
        )
        return null
    }
}

/**
 * Loads Meta's script for the pixel `id`, as Meta's own snippet does, with
 * two of its switches off: automatic configuration (`autoConfig`), which
 * would send the text of the buttons clicked and what the page's markup
 * says of it, and the view it sends on each change of address
 * (`disablePushState`), since the router's views are sent instead, only of
 * the pages Meta may see. Answers `fbq`.
 */
export function installMeta(id: string): MetaCall {
    let fbq = window.fbq
    if (fbq === undefined) {
        const queued: unknown[] = []
        const made: MetaFunction = Object.assign(
            (...args: unknown[]) => {
                if (made.callMethod === undefined) {
                    made.queue.push(args)
                } else {
                    made.callMethod.apply(made, args)
                }
            },
            { queue: queued, loaded: true, version: "2.0" }
        )
        made.push = made
        made.disablePushState = true
        window.fbq = made
        window._fbq ??= made
        fbq = made

        const script = document.createElement("script")
        script.async = true
        script.src = META_SCRIPT
        document.head.append(script)
    }
    fbq("set", "autoConfig", false, id)
    fbq("init", id)
    return fbq
}

/**
 * Whether Meta may see the page now: its address is only its path and a
 * campaign's tags (`plainAddress`), and it isn't a private screen, inside
 * `data-private`, as the dashboard is.
 */
export function metaMaySee() {
    return (
        plainAddress(
            new URL(window.location.href),
            (id) => document.getElementById(id) !== null
        ) && document.querySelector("[data-private]") === null
    )
}

/**
 * Wires `pixel` to the router: asks the server, and sends a view for each
 * page the router resolves after the first, unless only its query or
 * fragment changed. Answers how to unwire it.
 */
export function listenForMeta(pixel: MetaPixel, router: VisitorsRouter) {
    let path = window.location.pathname
    pixel.begin()
    return router.subscribe("onResolved", (event) => {
        const next = event.toLocation.pathname
        if (next !== path) {
            path = next
            try {
                pixel.navigated()
            } catch (error) {
                console.debug("Visitors: Meta's pixel threw", { error })
            }
        }
    })
}
