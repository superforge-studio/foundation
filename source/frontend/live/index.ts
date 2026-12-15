import { useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import type { LiveEvent } from "@/backend/live/routes"
import { LiveRefresher } from "./refresher"

// Keeping the admin's screens as the app's data is: a stream of what
// changes, the moment it's saved (`GET /api/live`, backend/live/), open
// while the admin is, and on each change, the queries that show it read
// again (./queries.ts says which, the app's own in ./app.ts), when
// (./refresher.ts). README.md here has the whole of it.

// Where the stream is: a path the typed client can't open, since a
// browser's EventSource does the asking
const LIVE_PATH = "/api/live"
// How long after the browser gives up on the stream it's opened again,
// doubling to the most: the browser opens it again itself after a dropped
// connection, but not after an answer that isn't a stream, like a 503 from
// a server stopping, or Railway's page while the app is down
const REOPEN_FIRST_MS = 2000
const REOPEN_MOST_MS = 60_000

/**
 * Keeps what's on screen as the app's data is: a stream of its changes,
 * open while the admin is, even in a tab that's hidden, and on each
 * change, what it touched read again, a moment later, once the person's
 * own writes in flight have landed, and in a hidden tab once it's showing.
 * A stream opened again, after it ended or dropped, reads everything
 * again, since what changed meanwhile wasn't heard, and so does a poll,
 * every minute while the stream is open and every 30 seconds while it
 * isn't. Mounted once, behind login (routes/admin/route.tsx).
 */
export function useLive() {
    const query_client = useQueryClient()

    useEffect(() => {
        const refresher = new LiveRefresher({
            invalidate: (key, over_read) => {
                void query_client.invalidateQueries(
                    { queryKey: key },
                    { cancelRefetch: over_read }
                )
            },
            writing: () => query_client.isMutating() > 0,
            visible: () => document.visibilityState === "visible"
        })
        let source: EventSource | null = null
        let reopen: ReturnType<typeof setTimeout> | null = null
        let reopen_after = REOPEN_FIRST_MS
        let opened_before = false

        const open = () => {
            reopen = null
            const opened = new EventSource(LIVE_PATH)
            source = opened
            opened.addEventListener("ready", () => {
                reopen_after = REOPEN_FIRST_MS
                refresher.connected(true)
                if (opened_before) {
                    refresher.missed()
                }
                opened_before = true
            })
            opened.addEventListener("change", (message) => {
                // The server writes this event's data from a `LiveEvent`
                // (backend/live/routes.ts), and a kind this page doesn't
                // know reads everything (`readsFor`)
                const event: LiveEvent = JSON.parse(message.data)
                refresher.heard(event.changes)
            })
            opened.addEventListener("missed", () => refresher.missed())
            opened.addEventListener("error", () => {
                refresher.connected(false)
                if (opened.readyState === EventSource.CLOSED) {
                    // The browser gave up on it: opened again in a while
                    source = null
                    reopen = setTimeout(open, reopen_after)
                    reopen_after = Math.min(reopen_after * 2, REOPEN_MOST_MS)
                }
                // Otherwise the browser is opening it again itself, as the
                // server's `retry` says
            })
        }
        const shown = () => {
            if (document.visibilityState === "visible") {
                refresher.shown()
            }
        }

        open()
        document.addEventListener("visibilitychange", shown)
        return () => {
            document.removeEventListener("visibilitychange", shown)
            source?.close()
            if (reopen !== null) {
                clearTimeout(reopen)
            }
            refresher.stop()
        }
    }, [query_client])
}
