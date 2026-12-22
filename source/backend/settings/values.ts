import { appDatabase, type Database } from "@/database"
import { MINUTE } from "@/utilities/primitives/durations"
import {
    LIVE_SETTINGS,
    type LiveSettingKey,
    type LiveSettings,
    type LiveSettingValue
} from "@/utilities/settings/live"
import { appLive, type LiveListener } from "../live/listener"
import { newestChanges, readValue } from "./read"

// The live settings' values in this process's memory, so the code reads
// one synchronously where it uses it: `setting("claude_model")`. They're
// read from the database as the server starts, and again the moment a
// change is announced on the `live` channel, whichever process saved it,
// the old and new deployments alike, and every minute regardless. A value
// that no longer fits its setting's schema is read as the default, and
// logged once. README.md here has the whole of it.

// How often the values are read again even with no change heard, in case
// one went by while the listener's connection was down
const READ_AGAIN_EVERY_MS = MINUTE

/** The live settings' values, as one process holds them. */
export class LiveValues {
    // Each setting's value, as its schema read it, by its key: only those
    // set and fitting, the rest being their defaults
    private values: ReadonlyMap<string, unknown> = new Map()
    // The changes whose value didn't fit, already logged
    private unfit = new Set<string>()
    // Reads, one after another, so an older one never lands after a newer
    private reading: Promise<void> = Promise.resolve()
    private timer: ReturnType<typeof setInterval> | null = null

    constructor(readonly definitions: LiveSettings) {}

    /**
     * `key`'s value: the one set, or its default. Throws for a key the
     * definitions don't list, which typecheck keeps `setting()` from.
     */
    get(key: string): unknown {
        const definition = Object.hasOwn(this.definitions, key)
            ? this.definitions[key]
            : undefined
        if (definition === undefined) {
            throw new Error(`No live setting is called ${key}`)
        } else if (this.values.has(key)) {
            return this.values.get(key)
        } else {
            return definition.default
        }
    }

    /**
     * Reads every value from `database` again, after any read already
     * going. Never throws: a read that fails keeps the values there are,
     * and is logged.
     */
    read(database: Database) {
        this.reading = this.reading.then(async () => {
            try {
                await this.readNow(database)
            } catch (error) {
                console.error("Couldn't read the live settings", { error })
            }
        })
        return this.reading
    }

    /**
     * Reads the values, then again whenever `live` hears a setting change,
     * or that it may have missed one, and every minute, until it closes.
     */
    async follow(database: Database, live: LiveListener) {
        await this.read(database)
        await live.subscribe((heard) => {
            if (heard === "closing") {
                this.stop()
            } else if (heard === "missed" || heard.kind === "settings") {
                void this.read(database)
            }
        })
        this.timer ??= setInterval(
            () => void this.read(database),
            READ_AGAIN_EVERY_MS
        )
        // Nothing keeps the process alive for it
        this.timer.unref()
    }

    /** Stops reading the values every minute. */
    stop() {
        if (this.timer !== null) {
            clearInterval(this.timer)
            this.timer = null
        }
    }

    private async readNow(database: Database) {
        const newest = await newestChanges(
            database,
            Object.keys(this.definitions)
        )
        const values = new Map<string, unknown>()
        for (const change of newest) {
            const definition = this.definitions[change.key]
            if (definition === undefined || change.value === null) {
                continue
            }
            const read = readValue(definition, change.value)
            if (read.ok) {
                values.set(change.key, read.data)
            } else if (!this.unfit.has(change.id)) {
                this.unfit.add(change.id)
                console.warn(
                    "A live setting's value no longer fits, so its default is used",
                    {
                        key: change.key,
                        change_id: change.id,
                        value: change.value,
                        problem: read.error
                    }
                )
            }
        }
        this.values = values
    }
}

declare global {
    // One for the process, however often Vite's dev server evaluates this
    // module again
    var appLiveSettingValues: LiveValues | undefined
}

/** This process's values, of every live setting the app lists. */
export function appLiveValues() {
    globalThis.appLiveSettingValues ??= new LiveValues(LIVE_SETTINGS)
    return globalThis.appLiveSettingValues
}

/**
 * A live setting's value, as it is now: what the code calls where it uses
 * one, `setting("claude_model")`, each time, never once as a constant when
 * a module loads, so a change takes effect at once. Its default until the
 * server has read them as it starts, and in a test.
 */
export function setting<Key extends LiveSettingKey>(
    key: Key
): LiveSettingValue<Key> {
    // The values are kept as each key's own schema read them, so `key`'s is
    // its schema's type, which a Map can't say of each key
    return appLiveValues().get(key) as LiveSettingValue<Key>
}

/**
 * Reads the live settings as the server starts, and follows their changes
 * (source/node.ts, and a dev server as it first loads source/server.ts).
 * An app that lists none holds no connection for them.
 */
export async function followSettings() {
    const values = appLiveValues()
    if (Object.keys(values.definitions).length === 0) {
        return
    }
    try {
        await values.follow(appDatabase(), appLive())
    } catch (error) {
        console.error("Couldn't follow the live settings", { error })
    }
}
