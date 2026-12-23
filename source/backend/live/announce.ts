import { sql } from "drizzle-orm"
import { z } from "zod"
import type { Database } from "@/database"
import { APP_LIVE_KINDS } from "./app"

// What changed in the app's data, said the moment it's saved, so every
// browser with the admin open reads it again at once rather than on a
// timer. It goes through Postgres's NOTIFY, so every server process hears
// it, whichever one saved it: a route's write in one, a workflow's step in
// another, the old and new deployments side by side while a deploy goes
// out (./listener.ts). README.md here has the whole of it.

/** The Postgres channel changes are said on. */
export const LIVE_CHANNEL = "live"

/**
 * The template's kinds of change: `team`, someone on the team logging in,
 * which Settings' Team shows (auth/login.ts), and `settings`, a live
 * setting changed, by its key, which every process reads again
 * (settings/values.ts), and Settings' Preferences show, and `job-requests`,
 * a job asked for that needs a person's approval, or one approved or
 * declined (jobs/), by the request's ID, which its own page shows.
 */
export const TEMPLATE_LIVE_KINDS = ["team", "settings", "job-requests"] as const

/** Every kind of change there is: the template's, then this app's (./app.ts). */
export const LIVE_KINDS = [...TEMPLATE_LIVE_KINDS, ...APP_LIVE_KINDS] as const

export type TemplateLiveKind = (typeof TEMPLATE_LIVE_KINDS)[number]
export type AppLiveKind = (typeof APP_LIVE_KINDS)[number]
export type LiveKind = (typeof LIVE_KINDS)[number]

/**
 * A change as it's said and heard: its kind, and the ID of the one thing
 * it's about, or null when it's about the kind as a whole. Never anything
 * else: whoever hears it reads the change through the API, with their own
 * role's checks, so a change says only where to look.
 */
export const live_change = z.object({
    kind: z.enum(LIVE_KINDS),
    // Postgres takes a NOTIFY's payload up to 8000 bytes
    id: z.string().min(1).max(200).nullable()
})
export type LiveChange = z.infer<typeof live_change>

/**
 * Says that something of `kind` changed, the thing whose ID is `id` if
 * it's about one, to every server process listening, and so to every
 * browser with the admin open. Call it with the write: inside its
 * transaction, Postgres sends it only once that commits, so no browser
 * reads before the change is there, and never if it rolls back; after
 * one, or with no transaction, it's sent at once. Never throws: a change
 * nobody hears about is still saved, and the browsers' own reading every
 * minute catches it up.
 */
export async function announce(
    database: Database,
    change: { kind: LiveKind; id?: string | null }
) {
    const parsed = live_change.safeParse({
        kind: change.kind,
        id: change.id ?? null
    })
    if (!parsed.success) {
        // Checked before anything reaches Postgres, since a NOTIFY that
        // fails inside a transaction would fail the whole of it
        console.warn("A live change wasn't announced, since it isn't one", {
            kind: change.kind,
            error: parsed.error
        })
        return
    }
    try {
        await database.execute(
            sql`select pg_notify(${LIVE_CHANNEL}, ${JSON.stringify(parsed.data)})`
        )
    } catch (error) {
        console.warn("A live change wasn't announced", {
            kind: change.kind,
            error
        })
    }
}
