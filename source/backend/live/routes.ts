import { Hono } from "hono"
import { streamSSE } from "hono/streaming"
import { inBrowser, loggedIn } from "../auth/logged-in"
import type { ApiEnvironment } from "../context"
import { failure } from "../failures"
import type { LiveChange } from "./announce"
import type { Heard } from "./listener"

// A browser's stream of the app's changes, as server-sent events, under
// /api/live: what changed, the moment it's saved (./announce.ts), so the
// admin's open screens read it again at once (frontend/live/). For anyone
// on the team logged in in a browser, never a token: a script or Claude
// asks the API when it needs to know. A change says only its kind and an
// ID, so whoever hears it reads what changed through the routes, with
// their own role's checks.

// A stream ends after this long, and the browser opens another, so none
// outlives what a proxy on the way allows: Railway's edge lets a request
// that keeps sending run 15 minutes
const STREAM_FOR_MS = 5 * 60 * 1000
// Something this often on a quiet stream, which Railway's edge would close
// after 5 minutes of nothing, and Cloudflare, in front of some domains,
// after 100 seconds
const HEARTBEAT_MS = 25_000
// How soon the browser opens the stream again once it ends
const REOPEN_AFTER_MS = 1000
// The most changes one event lists: past it, each kind is said once, as
// a whole (`id` null), as a change to many things at once would be
const MOST_AT_ONCE = 100

/** What one `change` event says: every change heard since the last one. */
export type LiveEvent = { changes: LiveChange[] }

export const liveRoutes = new Hono<ApiEnvironment>().get(
    "/live",
    loggedIn,
    inBrowser,
    async (context) => {
        const { live } = context.var
        if (live.stopped) {
            // The browser opens it again a moment later, on the deployment
            // taking over
            return failure(
                context,
                503,
                "stopping",
                "The server is stopping: open the stream again"
            )
        }
        return streamSSE(context, async (stream) => {
            // What's been heard since the last event, and the wait to wake
            const heard: Heard[] = []
            let wake: (() => void) | null = null
            const hear = (each: Heard) => {
                heard.push(each)
                wake?.()
            }
            stream.onAbort(() => hear("closing"))
            const unsubscribe = await live.subscribe(hear)
            const ends_at = Date.now() + STREAM_FOR_MS
            try {
                await stream.writeSSE({
                    event: "ready",
                    data: "{}",
                    retry: REOPEN_AFTER_MS
                })
                let closing = false
                while (!closing && Date.now() < ends_at) {
                    if (heard.length === 0) {
                        await new Promise<void>((resolve) => {
                            const timer = setTimeout(
                                resolve,
                                Math.min(HEARTBEAT_MS, ends_at - Date.now())
                            )
                            wake = () => {
                                clearTimeout(timer)
                                resolve()
                            }
                        })
                        wake = null
                    }
                    const taken = heard.splice(0)
                    closing = taken.includes("closing")
                    if (closing) {
                        // The browser went, or the process is stopping:
                        // nothing more to say
                    } else if (taken.includes("missed")) {
                        await stream.writeSSE({ event: "missed", data: "{}" })
                    } else if (taken.length === 0) {
                        await stream.write(": still here\n\n")
                    } else {
                        const event: LiveEvent = {
                            changes: gathered(taken)
                        }
                        await stream.writeSSE({
                            event: "change",
                            data: JSON.stringify(event)
                        })
                    }
                }
            } catch (error) {
                console.warn("A live stream ended early", { error })
            } finally {
                unsubscribe()
            }
        })
    }
)

/**
 * The changes heard, each once, in the order first heard: past
 * `MOST_AT_ONCE`, each kind once, as a whole.
 */
export function gathered(taken: Heard[]) {
    const changes = new Map<string, LiveChange>()
    for (const each of taken) {
        if (typeof each !== "string") {
            changes.set(JSON.stringify([each.kind, each.id]), each)
        }
    }
    if (changes.size <= MOST_AT_ONCE) {
        return [...changes.values()]
    } else {
        const kinds = new Set([...changes.values()].map((each) => each.kind))
        return [...kinds].map((kind): LiveChange => ({ kind, id: null }))
    }
}
