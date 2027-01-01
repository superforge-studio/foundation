import { eq } from "drizzle-orm"
import { generateVAPIDKeys } from "web-push"
import type { Database } from "@/database"
import { push_keys } from "@/database/schema"

// The server's VAPID key pair (RFC 8292), which signs each notification, so
// a browser's push service takes pushes for a browser only from the app it
// subscribed with. It's kept in the database, `internal.push_keys`, made the
// first time anything needs it, so a copy sends notifications with nothing
// to set on Railway and no secret for anyone to make. The public half is
// handed to each browser that turns notifications on (routes.ts), and the
// private half never leaves the server.

/** The pair, both halves in URL-safe base64. */
export type VapidKeys = { public_key: string; private_key: string }

// Its row's name: the one pair the app signs with
const VAPID = "vapid"

/**
 * The server's key pair, made the first time it's asked for. Two servers
 * asking at once, like the old and new deployments while a deploy goes
 * out, each make one and insert it, keeping whatever's there, then both
 * read back the one that was kept, so they sign with the same pair.
 */
export async function pushKeys(database: Database): Promise<VapidKeys> {
    const found = await keptKeys(database)
    if (found !== undefined) {
        return found
    }
    const made = generateVAPIDKeys()
    await database
        .insert(push_keys)
        .values({
            name: VAPID,
            public_key: made.publicKey,
            private_key: made.privateKey
        })
        .onConflictDoNothing({ target: push_keys.name })
    const kept = await keptKeys(database)
    if (kept === undefined) {
        throw new Error("The push keys' insert kept no row")
    }
    if (kept.public_key === made.publicKey) {
        console.info("Made the server's push keys", {
            public_key: kept.public_key
        })
    }
    return kept
}

// The pair kept, if there is one yet
async function keptKeys(database: Database) {
    const [kept] = await database
        .select({
            public_key: push_keys.public_key,
            private_key: push_keys.private_key
        })
        .from(push_keys)
        .where(eq(push_keys.name, VAPID))
    return kept
}

/**
 * Who a push service can reach about the app's pushes, which VAPID signs
 * into each one: the app's own origin, `https://` and the domain Railway
 * gives the service (`RAILWAY_PUBLIC_DOMAIN`, which Railway sets itself).
 * Anywhere else, a dev server or the tests, it's `https://localhost`, which
 * Google's and Mozilla's push services take, and Apple's refuses: a dev
 * server's notifications reach Chrome, Edge and Firefox, but not Safari.
 */
export function vapidSubject() {
    const domain = process.env.RAILWAY_PUBLIC_DOMAIN?.trim()
    if (domain !== undefined && /^[a-z0-9.-]+$/i.test(domain)) {
        return `https://${domain}`
    } else {
        return "https://localhost"
    }
}
