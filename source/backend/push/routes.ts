import { Hono } from "hono"
import { z } from "zod"
import { SETTINGS } from "@/utilities/settings"
import { inBrowser, loggedIn } from "../auth/logged-in"
import type { ApiEnvironment } from "../context"
import { failure, validated } from "../failures"
import { pushKeys } from "./keys"
import { sendOne } from "./notify"
import {
    findSubscription,
    forgetSubscription,
    keepSubscription
} from "./subscriptions"

// Turning notifications on and off in a browser, under /api/push: the
// browser subscribes with its push service using the server's public key,
// then hands over where it takes pushes and its keys, which `notify`
// sends to (notify.ts). Each route is the logged-in person's own, about the
// browser they're in. Only a browser turns notifications on, never a token,
// so one that leaks can't have someone's notifications sent to another
// browser (`inBrowser`).

// The push services browsers subscribe with: Google's (Chrome, Edge on a
// phone, and every browser on Android), Mozilla's (Firefox), Apple's
// (Safari, and every browser on an iPhone) and Microsoft's (Edge on
// Windows). A subscription anywhere else is refused, so the server only
// ever sends to one of them, never to an address someone chose.
const PUSH_SERVICES = [
    "fcm.googleapis.com",
    "push.services.mozilla.com",
    "push.apple.com",
    "notify.windows.com"
]

const endpoint = z
    .url()
    .max(2048)
    .refine((url) => {
        const { protocol, hostname } = new URL(url)
        return (
            protocol === "https:" &&
            PUSH_SERVICES.some(
                (service) =>
                    hostname === service || hostname.endsWith(`.${service}`)
            )
        )
    }, "Not a push service's address")

// A key as browsers write them, in URL-safe base64
const key = z
    .string()
    .regex(/^[A-Za-z0-9_-]+=*$/)
    .max(200)

const subscription = z.object({
    endpoint,
    keys: z.object({ p256dh: key, auth: key })
})
const this_browser = z.object({ endpoint })

export const pushRoutes = new Hono<ApiEnvironment>()
    // The server's public key, which a browser subscribes with
    .get("/push/key", loggedIn, inBrowser, async (context) => {
        const keys = await pushKeys(context.var.database)
        return context.json({ public_key: keys.public_key }, 200)
    })

    // Notifications on in this browser, for whoever's logged in: one that
    // someone else turned them on in is theirs now
    .put(
        "/push/subscription",
        loggedIn,
        inBrowser,
        validated("json", subscription),
        async (context) => {
            const { endpoint, keys } = context.req.valid("json")
            await keepSubscription(context.var.database, context.var.user.id, {
                endpoint,
                p256dh: keys.p256dh,
                auth: keys.auth
            })
            return context.json({ on: true as const }, 200)
        }
    )

    // Notifications off in this browser, which logging out does too: only
    // its own person's, and already off is off
    .delete(
        "/push/subscription",
        loggedIn,
        inBrowser,
        validated("json", this_browser),
        async (context) => {
            await forgetSubscription(
                context.var.database,
                context.var.user.id,
                context.req.valid("json").endpoint
            )
            return context.json({ off: true as const }, 200)
        }
    )

    // A notification to this browser, to see that they work
    .post(
        "/push/test",
        loggedIn,
        inBrowser,
        validated("json", this_browser),
        async (context) => {
            const { database, user, push } = context.var
            const found = await findSubscription(
                database,
                user.id,
                context.req.valid("json").endpoint
            )
            if (!found.ok) {
                return failure(
                    context,
                    404,
                    found.error,
                    "Notifications aren't on in this browser"
                )
            }
            const sent = await sendOne(
                database,
                found.data,
                {
                    title: "Notifications are on",
                    body: `This is how ${SETTINGS.site_title} tells you when something needs you.`,
                    url: "/admin/account",
                    tag: "test"
                },
                await pushKeys(database),
                push
            )
            if (sent === "sent") {
                return context.json({ sent: true as const }, 200)
            } else if (sent === "gone") {
                return failure(
                    context,
                    410,
                    "gone",
                    "This browser's notifications ran out: turn them on again"
                )
            } else {
                return failure(
                    context,
                    502,
                    "failed",
                    "The browser's push service didn't take it. Try again in a moment."
                )
            }
        }
    )
