import { and, eq, inArray, isNull } from "drizzle-orm"
import type { Database } from "@/database"
import { push_subscriptions, users } from "@/database/schema"
import { pushKeys, type VapidKeys } from "./keys"
import {
    type PushMessage,
    type PushSender,
    type PushTarget,
    pushService,
    saidIn,
    sendWebPush
} from "./send"
import { forgetGone } from "./subscriptions"

// What the app calls to tell people something: a notification to every
// browser each of them turned notifications on in, on a phone's lock
// screen or a computer's corner, even with the app closed. The template
// sends none of its own: a feature that has news for someone calls
// `notify` from a step of its workflow (README.md, "Sending one").

// How many go out at once: a push service answers each in a moment, and
// a few at a time keeps a long list from holding the step up
const SENDING_AT_ONCE = 5

/** How many browsers took it, were gone and forgotten, or failed. */
export type Notified = { sent: number; gone: number; failed: number }

/**
 * Sends `message` to every browser each of these people turned
 * notifications on in, while they're on the team (deactivated people get
 * none), a few at a time, and forgets each browser whose push service says
 * it's gone. **Never throws**: a notification that doesn't go out is
 * logged, and whatever it was about is still in the app, so the step that
 * calls it is never tried again for it. Answers how many went where, which
 * a workflow's step returns as it is. Call it from a step, after the write
 * it's about has landed:
 *
 *   await context.step("tell-assignee", () =>
 *       notify(context.database, [order.assignee_id], {
 *           title: "New order",
 *           body: `${order.customer_name} booked a detail for Friday`,
 *           url: `/admin/orders/${order.id}`,
 *           tag: `order-${order.id}`
 *       })
 *   )
 *
 * A step that runs again sends again, so give the message a `tag` of what
 * it's about: the device replaces the first with the second rather than
 * showing both. `send` is the web-push package's, or a test's stand-in.
 */
export async function notify(
    database: Database,
    user_ids: readonly string[],
    message: PushMessage,
    send: PushSender = sendWebPush
): Promise<Notified> {
    const notified: Notified = { sent: 0, gone: 0, failed: 0 }
    if (user_ids.length === 0) {
        return notified
    }
    try {
        const targets = await database
            .select({
                endpoint: push_subscriptions.endpoint,
                p256dh: push_subscriptions.p256dh,
                auth: push_subscriptions.auth
            })
            .from(push_subscriptions)
            .innerJoin(users, eq(users.id, push_subscriptions.user_id))
            .where(
                and(
                    inArray(push_subscriptions.user_id, [...new Set(user_ids)]),
                    isNull(users.deactivated_at)
                )
            )
        if (targets.length === 0) {
            return notified
        }
        const keys = await pushKeys(database)
        await eachAtMost(targets, SENDING_AT_ONCE, async (target) => {
            const sent = await sendOne(database, target, message, keys, send)
            notified[sent] += 1
        })
    } catch (error) {
        console.error("Notifications weren't sent", {
            user_ids,
            ...saidIn(message),
            error
        })
    }
    return notified
}

/**
 * Sends one notification to one browser, and forgets the browser if its
 * push service says it's gone: what `notify` does for each, and the test
 * notification does for one (routes.ts). Never throws.
 */
export async function sendOne(
    database: Database,
    target: PushTarget,
    message: PushMessage,
    keys: VapidKeys,
    send: PushSender
): Promise<keyof Notified> {
    try {
        const sent = await send(target, message, keys)
        if (sent.ok) {
            return "sent"
        } else if (sent.error === "gone") {
            await forgetGone(database, target.endpoint)
            return "gone"
        } else {
            return "failed"
        }
    } catch (error) {
        console.error("A notification wasn't sent", {
            push_service: pushService(target.endpoint),
            ...saidIn(message),
            error
        })
        return "failed"
    }
}

// Runs `each` over `items`, at most `at_once` at a time
async function eachAtMost<Item>(
    items: readonly Item[],
    at_once: number,
    each: (item: Item) => Promise<void>
) {
    let next = 0
    const worker = async () => {
        while (next < items.length) {
            const item = items[next]
            next += 1
            if (item !== undefined) {
                await each(item)
            }
        }
    }
    await Promise.all(
        Array.from({ length: Math.min(at_once, items.length) }, worker)
    )
}
