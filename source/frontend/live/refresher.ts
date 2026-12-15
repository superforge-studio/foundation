import type { QueryKey } from "@tanstack/react-query"
import {
    type HeardChange,
    LIVE_QUERIES,
    type LiveReads,
    readsFor
} from "./queries"

// When the page reads its queries again for the live stream's changes
// (./index.ts), apart from the browser, so the tests run it in Node: a
// moment after a change, so changes that land together are read once;
// once the person's own writes in flight have landed; once the tab is
// showing; and every so often regardless, in case the stream missed
// something.

// How long after a change the page reads again, gathering what comes with it
const GATHER_FOR_MS = 250
// How long a read waits for the person's own write to land first, again
// and again, and the longest it waits in all, so a write that never
// settles can't keep the page from reading
const WRITING_WAIT_MS = 500
const WRITING_WAIT_MOST_MS = 10_000
// How often everything is read again on its own: while the stream is open,
// in case it missed something, and while it isn't, the page's way of
// keeping up
export const POLL_WHILE_LIVE_MS = 60_000
export const POLL_OTHERWISE_MS = 30_000

/** What the refresher reads and does in the page (./index.ts). */
export type RefresherPage = {
    /**
     * Reads the query whose key starts with `key` again. `over_read` says
     * whether to start again over a read of it already in flight, which
     * began before the change and may not have it.
     */
    invalidate(key: QueryKey, over_read: boolean): void
    /** Whether any of the person's own writes is in flight. */
    writing(): boolean
    /** Whether the tab is showing. */
    visible(): boolean
}

export class LiveRefresher {
    // What to read again: the keys changes named, which start again over a
    // read in flight, and whether everything is to be read, and how
    private readonly changed = new Map<string, QueryKey>()
    private everything: "no" | "over-reads" | "unless-reading" = "no"
    // The tab just came back to the front, and TanStack Query reads its
    // queries then itself: what's read now doesn't start them again
    private catching_up = false
    private timer: ReturnType<typeof setTimeout> | null = null
    private writing_since: number | null = null
    private poll: ReturnType<typeof setInterval> | null = null
    private poll_every: number | null = null

    constructor(
        private readonly page: RefresherPage,
        private readonly queries: Record<string, LiveReads> = LIVE_QUERIES
    ) {
        this.connected(false)
    }

    /** Changes the stream said: read a moment from now. */
    heard(changes: readonly HeardChange[]) {
        for (const key of readsFor(changes, this.queries)) {
            this.changed.set(JSON.stringify(key), key)
        }
        this.soon(GATHER_FOR_MS)
    }

    /**
     * The stream opened again, or missed some changes: everything is read
     * again at once, since what changed meanwhile wasn't heard.
     */
    missed() {
        this.everything = "over-reads"
        this.soon(0)
    }

    /** Whether the stream is open, which sets how often the page polls. */
    connected(open: boolean) {
        const every = open ? POLL_WHILE_LIVE_MS : POLL_OTHERWISE_MS
        if (every === this.poll_every) {
            return
        }
        if (this.poll !== null) {
            clearInterval(this.poll)
        }
        this.poll_every = every
        this.poll = setInterval(() => {
            if (this.everything === "no") {
                this.everything = "unless-reading"
            }
            this.soon(0)
        }, every)
    }

    /** The tab is showing again: what it put off while hidden is read now. */
    shown() {
        if (this.changed.size > 0 || this.everything !== "no") {
            this.catching_up = true
            this.soon(0)
        }
    }

    /** Stops reading, as the page closes the stream. */
    stop() {
        if (this.timer !== null) {
            clearTimeout(this.timer)
            this.timer = null
        }
        if (this.poll !== null) {
            clearInterval(this.poll)
            this.poll = null
        }
    }

    private soon(delay: number) {
        if (this.timer === null) {
            this.timer = setTimeout(() => this.read(), delay)
        }
    }

    private read() {
        this.timer = null
        if (!this.page.visible()) {
            // Kept for when it's showing (`shown`): a hidden tab reads
            // nothing
            return
        }
        // Not while the person's own write is in flight: the screen shows
        // it already, and reading before it lands would take it off for a
        // moment
        const now = Date.now()
        if (this.page.writing()) {
            this.writing_since ??= now
            if (now - this.writing_since < WRITING_WAIT_MOST_MS) {
                this.soon(WRITING_WAIT_MS)
                return
            }
        }
        this.writing_since = null

        const changed = new Map(this.changed)
        this.changed.clear()
        const everything = this.everything
        this.everything = "no"
        const over_reads = !this.catching_up
        this.catching_up = false
        if (everything === "over-reads") {
            for (const key of readsFor("everything", this.queries)) {
                changed.set(JSON.stringify(key), key)
            }
        }
        for (const key of changed.values()) {
            this.page.invalidate(key, over_reads)
        }
        if (everything === "unless-reading") {
            for (const key of readsFor("everything", this.queries)) {
                if (!changed.has(JSON.stringify(key))) {
                    this.page.invalidate(key, false)
                }
            }
        }
    }
}
