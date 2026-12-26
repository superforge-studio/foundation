import { client } from "@/backend/client"
import { isInstalledApp, isIOS } from "./device"

// Notifications in this browser: the service worker that shows them
// (public/service-worker.js), and subscribing with the browser's push
// service, whose address and keys the server sends them to
// (backend/push/routes.ts). Each browser is on or off by itself, for
// whoever's logged in on it. Browser-only, like everything that calls it
// (./index.ts): from a click or an effect, never in the prerender.

/**
 * Where notifications stand in this browser: it can't show them at all,
 * it's an iPhone that has to add the app to its Home Screen first, the
 * person blocked them, or they're off or on.
 */
export type PushState =
    | "unsupported"
    | "install-first"
    | "blocked"
    | "off"
    | "on"

/** The service worker, from the site's root, so it covers every page. */
export const WORKER_PATH = "/service-worker.js"

let registering: Promise<ServiceWorkerRegistration | null> | null = null

/**
 * The service worker, registered the first time it's asked for, once it's
 * running: what a push needs, and what turning them on subscribes with.
 * Null where there's none to be had.
 */
export function serviceWorker(): Promise<ServiceWorkerRegistration | null> {
    if (!("serviceWorker" in navigator)) {
        return Promise.resolve(null)
    }
    registering ??= navigator.serviceWorker
        .register(WORKER_PATH)
        .then(() => navigator.serviceWorker.ready)
        .catch((error: unknown) => {
            console.warn("The service worker wasn't registered", { error })
            registering = null
            return null
        })
    return registering
}

/** Where notifications stand in this browser. Never throws. */
export async function pushState(): Promise<PushState> {
    if (!supported()) {
        return isIOS() && !isInstalledApp() ? "install-first" : "unsupported"
    } else if (Notification.permission === "denied") {
        return "blocked"
    } else if (Notification.permission === "default") {
        return "off"
    } else {
        return (await subscription()) === null ? "off" : "on"
    }
}

/**
 * Turns notifications on in this browser: asks the person, subscribes with
 * the browser's push service, and hands the server where to send them.
 * Call it straight from a click, before anything else is awaited, since a
 * browser only asks during one. `declined` when they closed the browser's
 * question without answering, `blocked` when they said no.
 */
export async function turnOnPush(): AsyncOperationResult<
    null,
    "declined" | "blocked" | "unavailable"
> {
    if (!supported()) {
        return { ok: false, error: "unavailable" }
    }
    let permission: NotificationPermission
    try {
        permission = await Notification.requestPermission()
    } catch (error) {
        console.warn("The browser didn't ask about notifications", { error })
        return { ok: false, error: "unavailable" }
    }
    if (permission === "denied") {
        return { ok: false, error: "blocked" }
    } else if (permission !== "granted") {
        return { ok: false, error: "declined" }
    } else if ((await subscribe()) === null) {
        // A subscription the server didn't keep goes too, so this browser
        // reads as off, and turning them on again starts afresh
        await (await subscription())?.unsubscribe().catch(() => false)
        return { ok: false, error: "unavailable" }
    } else {
        return { ok: true, data: null }
    }
}

/**
 * Keeps the server's record of this browser in step while notifications
 * are on in it: whoever's logged in now gets them, and a subscription made
 * with a key the server no longer has is made again with the one it has.
 * The admin calls it as it opens (./index.ts). Never throws.
 */
export async function keepPushCurrent() {
    if (
        supported() &&
        Notification.permission === "granted" &&
        (await subscription()) !== null
    ) {
        await subscribe()
    }
}

/**
 * Turns notifications off in this browser: the server forgets it, then the
 * browser's push service does. Logging out does it too, so no one gets
 * notifications in a browser they've left (queries/auth.ts). Never throws.
 */
export async function turnOffPush() {
    const subscribed = await subscription()
    if (subscribed === null) {
        return
    }
    try {
        await client.api.push.subscription.$delete({
            json: { endpoint: subscribed.endpoint }
        })
    } catch (error) {
        console.warn("The server wasn't told notifications are off", {
            error
        })
    }
    try {
        await subscribed.unsubscribe()
    } catch (error) {
        console.warn("The browser didn't unsubscribe", { error })
    }
}

/**
 * Sends this browser a notification, to see that they work: `off` when
 * the server doesn't have this browser for whoever's logged in, `gone`
 * when its push service has dropped it, which is unsubscribed here too,
 * so turning them on again starts afresh, and `failed` for anything else.
 */
export async function sendTestPush(): AsyncOperationResult<
    null,
    "off" | "gone" | "failed"
> {
    const subscribed = await subscription()
    if (subscribed === null) {
        return { ok: false, error: "off" }
    }
    try {
        const response = await client.api.push.test.$post({
            json: { endpoint: subscribed.endpoint }
        })
        if (response.ok) {
            return { ok: true, data: null }
        } else if (response.status === 404) {
            return { ok: false, error: "off" }
        } else if (response.status === 410) {
            await subscribed.unsubscribe().catch(() => false)
            return { ok: false, error: "gone" }
        } else {
            return { ok: false, error: "failed" }
        }
    } catch (error) {
        console.warn("The test notification wasn't sent", { error })
        return { ok: false, error: "failed" }
    }
}

/**
 * Answers the service worker (public/service-worker.js), which asks a
 * page whether it's showing the admin: the page in front, before it keeps
 * a notification back, and every one, to pick the tab a clicked one opens
 * in. Any other message gets no answer.
 */
export function answerInFront({
    data,
    ports
}: {
    data: unknown
    ports: readonly Pick<MessagePort, "postMessage">[]
}) {
    if (
        typeof data === "object" &&
        data !== null &&
        "type" in data &&
        data.type === "in-front"
    ) {
        ports[0]?.postMessage(true)
    }
}

/**
 * Where a notification clicked while the admin was open said to go, from
 * the service worker's message (public/service-worker.js), as a path on
 * this site, or null for a message that isn't one, or an address
 * elsewhere.
 */
export function openedAt(message: unknown, origin: string): string | null {
    if (
        typeof message !== "object" ||
        message === null ||
        !("type" in message) ||
        message.type !== "open" ||
        !("url" in message) ||
        typeof message.url !== "string"
    ) {
        return null
    }
    // Not `URL.canParse`, which an iPhone before iOS 17 doesn't have
    try {
        const url = new URL(message.url, origin)
        return url.origin === origin
            ? url.pathname + url.search + url.hash
            : null
    } catch {
        return null
    }
}

/**
 * The server's public key, written as it answers it, in URL-safe base64,
 * as the bytes a browser subscribes with.
 */
export function keyBytes(text: string) {
    const base64 = text.replaceAll("-", "+").replaceAll("_", "/")
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
}

// Whether this browser can take pushes. An iPhone's Safari can only from
// the Home Screen, where it has `PushManager`.
function supported() {
    return (
        typeof window !== "undefined" &&
        "serviceWorker" in navigator &&
        "PushManager" in window &&
        "Notification" in window
    )
}

// This browser's subscription with its push service, if it has one, from
// the service worker already registered, never registering it
async function subscription(): Promise<PushSubscription | null> {
    if (!supported()) {
        return null
    }
    try {
        const registration = await navigator.serviceWorker.getRegistration("/")
        return (await registration?.pushManager.getSubscription()) ?? null
    } catch (error) {
        console.warn("This browser's subscription wasn't read", { error })
        return null
    }
}

// Subscribes with the server's key, making the subscription there was
// again when it was made with another, and hands it to the server, for
// whoever's logged in. Null when any of it didn't happen.
async function subscribe(): Promise<PushSubscription | null> {
    try {
        const registration = await serviceWorker()
        const answered = await client.api.push.key.$get()
        if (registration === null || answered.status !== 200) {
            return null
        }
        const key = keyBytes((await answered.json()).public_key)
        const existing = await registration.pushManager.getSubscription()
        if (existing !== null && !madeWith(existing, key)) {
            await existing.unsubscribe()
        }
        const subscribed =
            existing !== null && madeWith(existing, key)
                ? existing
                : await registration.pushManager.subscribe({
                      userVisibleOnly: true,
                      applicationServerKey: key
                  })
        const { keys } = subscribed.toJSON()
        if (keys?.p256dh === undefined || keys.auth === undefined) {
            return null
        }
        const kept = await client.api.push.subscription.$put({
            json: {
                endpoint: subscribed.endpoint,
                keys: { p256dh: keys.p256dh, auth: keys.auth }
            }
        })
        return kept.ok ? subscribed : null
    } catch (error) {
        console.warn("Notifications didn't turn on", { error })
        return null
    }
}

// Whether a subscription was made with this key
function madeWith(subscribed: PushSubscription, key: Uint8Array) {
    const made_with = subscribed.options.applicationServerKey
    if (made_with === null) {
        return false
    }
    const bytes = new Uint8Array(made_with)
    return (
        bytes.length === key.length &&
        bytes.every((byte, index) => byte === key[index])
    )
}
