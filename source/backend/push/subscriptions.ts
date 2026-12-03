import { and, eq } from "drizzle-orm"
import type { Database } from "@/database"
import { push_subscriptions } from "@/database/schema"
import type { PushTarget } from "./send"

// The browsers each of the team turned notifications on in
// (`internal.push_subscriptions`): kept as one turns them on, and forgotten
// as one turns them off, its push service says it's gone, or the session
// it was turned on in ends, however it ends (the table's `cascade`).

/**
 * Keeps a browser as `user_id`'s, for as long as the session it's logged
 * in with lasts (`session_hash`, the session's `token_hash`): a browser
 * someone else turned notifications on in is theirs now, with the keys it
 * has now, since a browser is one person's at a time.
 */
export async function keepSubscription(
    database: Database,
    user_id: string,
    session_hash: string,
    target: PushTarget
) {
    const { endpoint, p256dh, auth } = target
    await database
        .insert(push_subscriptions)
        .values({ endpoint, user_id, session_hash, p256dh, auth })
        .onConflictDoUpdate({
            target: push_subscriptions.endpoint,
            set: { user_id, session_hash, p256dh, auth }
        })
}

/**
 * Forgets a browser of `user_id`'s, and answers whether there was one:
 * nobody turns notifications off in someone else's.
 */
export async function forgetSubscription(
    database: Database,
    user_id: string,
    endpoint: string
) {
    const forgotten = await database
        .delete(push_subscriptions)
        .where(
            and(
                eq(push_subscriptions.endpoint, endpoint),
                eq(push_subscriptions.user_id, user_id)
            )
        )
        .returning({ endpoint: push_subscriptions.endpoint })
    return forgotten.length > 0
}

/**
 * Forgets a browser whoever's it is, when its push service says it's gone:
 * it unsubscribed, or its subscription ran out.
 */
export async function forgetGone(database: Database, endpoint: string) {
    await database
        .delete(push_subscriptions)
        .where(eq(push_subscriptions.endpoint, endpoint))
}

/** A browser of `user_id`'s, by where it takes pushes, if it's theirs. */
export async function findSubscription(
    database: Database,
    user_id: string,
    endpoint: string
): AsyncOperationResult<PushTarget, "not-found"> {
    const [found] = await database
        .select({
            endpoint: push_subscriptions.endpoint,
            p256dh: push_subscriptions.p256dh,
            auth: push_subscriptions.auth
        })
        .from(push_subscriptions)
        .where(
            and(
                eq(push_subscriptions.endpoint, endpoint),
                eq(push_subscriptions.user_id, user_id)
            )
        )
    if (found === undefined) {
        return { ok: false, error: "not-found" }
    } else {
        return { ok: true, data: found }
    }
}
