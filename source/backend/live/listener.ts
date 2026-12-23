import pg from "pg"
import { appDatabaseUrl } from "@/database"
import { LIVE_CHANNEL, type LiveChange, live_change } from "./announce"

// Hearing changes (./announce.ts) in this process: one connection of its
// own, `LISTEN`ing on the channel, made when the first thing here
// subscribes, the live settings as the server starts (settings/values.ts),
// and kept from then on, and each change handed to them and to every
// browser's stream (./routes.ts). A lost connection is made again, and every stream told it
// may have missed something. It's the one connection the app holds beside
// its pool and DBOS's, counted in database/index.ts's budget.

/**
 * What a stream hears: a change, `missed` when the connection was lost and
 * made again, so changes may have gone by unheard, or `closing` when the
 * process is stopping.
 */
export type Heard = LiveChange | "missed" | "closing"

type Subscriber = (heard: Heard) => void

// How long after a lost connection it's made again, doubling to the most
const RETRY_FIRST_MS = 1000
const RETRY_MOST_MS = 30_000
// How often the connection is checked, since one that quietly died would
// otherwise hear nothing and say nothing, and how long a check may take
const CHECK_EVERY_MS = 60_000
const CHECK_WITHIN_MS = 10_000

export class LiveListener {
    private readonly subscribers = new Set<Subscriber>()
    private client: pg.Client | null = null
    private connecting: Promise<void> | null = null
    private retry_after = RETRY_FIRST_MS
    private retry: ReturnType<typeof setTimeout> | null = null
    private check: ReturnType<typeof setInterval> | null = null
    private closed = false

    constructor(private readonly url: string) {}

    /** Whether the process has stopped listening, as it does when it stops. */
    get stopped() {
        return this.closed
    }

    /**
     * Hands each change to `subscriber` until the answer is called.
     * Resolves once this process is listening, so a change saved after it
     * is heard. When it can't listen yet, it resolves anyway, and the
     * subscriber hears `missed` once it can.
     */
    async subscribe(subscriber: Subscriber) {
        const unsubscribe = () => {
            this.subscribers.delete(subscriber)
        }
        if (this.closed) {
            subscriber("closing")
            return unsubscribe
        }
        this.subscribers.add(subscriber)
        try {
            await this.listen()
        } catch (error) {
            // Made again in a moment (`lost`), and the subscriber told it
            // missed something then
            console.warn("Couldn't listen for live changes yet", { error })
        }
        return unsubscribe
    }

    /** Tells every stream the process is stopping, and stops listening. */
    async close() {
        this.closed = true
        if (this.retry !== null) {
            clearTimeout(this.retry)
            this.retry = null
        }
        if (this.check !== null) {
            clearInterval(this.check)
            this.check = null
        }
        for (const subscriber of this.subscribers) {
            subscriber("closing")
        }
        this.subscribers.clear()
        const client = this.client
        this.client = null
        await client?.end().catch((error: unknown) => {
            console.warn("Couldn't stop listening for live changes cleanly", {
                error
            })
        })
    }

    // Connected and listening, connecting first if it isn't
    private listen() {
        if (this.client !== null) {
            return Promise.resolve()
        }
        this.connecting ??= this.connect().finally(() => {
            this.connecting = null
        })
        return this.connecting
    }

    private async connect() {
        const client = new pg.Client({
            connectionString: this.url,
            application_name: "app live",
            // So a connection that dies without a word fails, rather than
            // leaving the process deaf until the next check
            keepAlive: true,
            keepAliveInitialDelayMillis: 10_000,
            query_timeout: CHECK_WITHIN_MS
        })
        client.on("notification", (message) => this.heard(message.payload))
        client.on("error", (error) => {
            console.warn("Lost the connection that listens for live changes", {
                error
            })
            this.lost(client)
        })
        client.on("end", () => this.lost(client))
        try {
            await client.connect()
            await client.query(`listen ${LIVE_CHANNEL}`)
        } catch (error) {
            await client.end().catch((end_error: unknown) => {
                console.warn("Couldn't end a live connection that failed", {
                    error: end_error
                })
            })
            this.lost(client)
            throw error
        }
        if (this.closed) {
            // Stopped while it connected
            await client.end().catch((error: unknown) => {
                console.warn("Couldn't end a live connection once stopped", {
                    error
                })
            })
            return
        }
        this.client = client
        this.retry_after = RETRY_FIRST_MS
        this.check = setInterval(() => this.checkOn(client), CHECK_EVERY_MS)
        // Nothing keeps the process alive for it
        this.check.unref()
    }

    // The connection, asked something now and then, ended when it doesn't
    // answer in time, so it's made again
    private async checkOn(client: pg.Client) {
        try {
            await client.query("select 1")
        } catch (error) {
            console.warn("The connection that listens for live changes died", {
                error
            })
            await client.end().catch((end_error: unknown) => {
                console.warn("Couldn't end a live connection that died", {
                    error: end_error
                })
            })
            this.lost(client)
        }
    }

    // A change from Postgres, to every stream
    private heard(payload: string | undefined) {
        const parsed = (() => {
            try {
                return live_change.safeParse(JSON.parse(payload ?? ""))
            } catch (error) {
                return { success: false as const, error }
            }
        })()
        if (!parsed.success) {
            // Like a kind a newer deployment says, while a deploy goes out:
            // the stream reads everything again, so nothing is lost
            console.warn("Heard a live change that isn't one", {
                payload,
                error: parsed.error
            })
            for (const subscriber of this.subscribers) {
                subscriber("missed")
            }
        } else {
            for (const subscriber of this.subscribers) {
                subscriber(parsed.data)
            }
        }
    }

    // The connection is gone: while anyone is subscribed, it's made again,
    // and each stream told it may have missed changes meanwhile
    private lost(client: pg.Client) {
        if (this.client === client) {
            this.client = null
            if (this.check !== null) {
                clearInterval(this.check)
                this.check = null
            }
        }
        if (this.closed || this.retry !== null || this.client !== null) {
            return
        }
        this.retry = setTimeout(async () => {
            this.retry = null
            if (this.subscribers.size === 0) {
                // The next subscriber connects
                return
            }
            try {
                await this.listen()
                for (const subscriber of this.subscribers) {
                    subscriber("missed")
                }
            } catch (error) {
                // `connect` scheduled the next try
                console.warn("Couldn't listen for live changes again", {
                    error
                })
            }
        }, this.retry_after)
        this.retry.unref()
        this.retry_after = Math.min(this.retry_after * 2, RETRY_MOST_MS)
    }
}

declare global {
    // One for the process, however often Vite's dev server evaluates this
    // module again
    var appLiveListener: LiveListener | undefined
}

/** This process's listener, on the server's database, made the first time. */
export function appLive() {
    globalThis.appLiveListener ??= new LiveListener(appDatabaseUrl())
    return globalThis.appLiveListener
}

/**
 * Ends every browser's stream and stops listening, as the process stops
 * (source/node.ts, before the server closes, which waits for every request
 * to end), so each browser opens its stream again on the deployment that's
 * taking over. The listener stays, stopped, so a stream asked for after
 * this ends at once rather than listening again.
 */
export async function stopLive() {
    await globalThis.appLiveListener?.close()
}
