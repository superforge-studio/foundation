import webpush from "web-push"
import { withoutLinks } from "@/utilities/logs/links"
import { DAY } from "@/utilities/primitives/durations"
import { type VapidKeys, vapidSubject } from "./keys"

// Sending one notification to one browser, through its push service (Web
// Push, RFC 8030): encrypted for the browser's own keys, so the service
// carries it without reading it, and signed with the server's (keys.ts).
// The browser's service worker shows it (public/service-worker.js). This
// is the one wrapper for push services: what calls it is handed one, the
// web-push package's below on the server, and a stand-in in the tests
// (`context.var.push`, backend/context.ts).

// How long a push service keeps a notification for a browser that's
// offline, in seconds: past a day, it's no news
const KEEP_FOR_SECONDS = DAY / 1000

/** A browser that takes pushes: where, and the keys they're encrypted for. */
export type PushTarget = {
    endpoint: string
    p256dh: string
    auth: string
}

/** What a notification says, which the service worker shows. */
export type PushMessage = {
    title: string
    body: string
    /**
     * Where opening it goes: a path on the site, like `/admin/orders/42`.
     * The service worker opens nothing on another site.
     */
    url: string
    /**
     * What it's about, like `order-42`: one with the same tag replaces it
     * on the device, rather than piling up beside it
     */
    tag: string
    /**
     * The number on the app's icon, where the device shows one (an
     * installed app on an iPhone or a computer), 0 to clear it, or left
     * out to leave it as it is
     */
    badge?: number
}

/**
 * Sends one notification to one browser: `gone` when its push service says
 * the browser unsubscribed or its subscription ran out, so it's forgotten,
 * and `failed` for anything else, logged. Never throws.
 */
export type PushSender = (
    target: PushTarget,
    message: PushMessage,
    keys: VapidKeys
) => AsyncOperationResult<null, "gone" | "failed">

/** Sends through each browser's own push service, with the web-push package. */
export const sendWebPush: PushSender = async (target, message, keys) => {
    const { endpoint, p256dh, auth } = target
    try {
        const sent = await webpush.sendNotification(
            { endpoint, keys: { p256dh, auth } },
            JSON.stringify(message),
            {
                vapidDetails: {
                    subject: vapidSubject(),
                    publicKey: keys.public_key,
                    privateKey: keys.private_key
                },
                TTL: KEEP_FOR_SECONDS,
                urgency: "high"
            }
        )
        console.info("Sent a notification", {
            push_service: pushService(endpoint),
            status: sent.statusCode
        })
        return { ok: true, data: null }
    } catch (error) {
        // The endpoint itself is never logged: it's as good as an address
        // to send that browser notifications
        const status =
            error instanceof webpush.WebPushError ? error.statusCode : null
        if (status === 404 || status === 410) {
            console.info("A browser's subscription is gone", {
                push_service: pushService(endpoint),
                status
            })
            return { ok: false, error: "gone" }
        } else {
            console.warn("A notification wasn't sent", {
                push_service: pushService(endpoint),
                status,
                // What the push service said, or why it wasn't reached:
                // never the error's own `endpoint`
                answer:
                    error instanceof webpush.WebPushError
                        ? error.body
                        : String(error),
                ...saidIn(message)
            })
            return { ok: false, error: "failed" }
        }
    }
}

/**
 * What a notification said, as the logs say it: each link in its words is
 * cut to its site, since what someone wrote the business can have one that
 * lets in whoever has it.
 */
export function saidIn(message: PushMessage): PushMessage {
    return {
        ...message,
        title: withoutLinks(message.title),
        body: withoutLinks(message.body)
    }
}

/**
 * The push service a browser takes its pushes through, by its host, which
 * is all that's ever logged of where it takes them.
 */
export function pushService(endpoint: string) {
    return URL.canParse(endpoint) ? new URL(endpoint).host : "unknown"
}
