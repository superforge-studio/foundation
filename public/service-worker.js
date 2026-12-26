// The app's service worker: it shows the notifications the server pushes
// (source/backend/push/), puts the number a push carries on the app's
// icon, and opens the app where a notification points when it's clicked.
// It has no `fetch` handler, so it never stands between the app and the
// network, and the site works as it would without it. The admin registers
// it once someone's logged in (source/frontend/notifications/), and it's
// served as it is from the site's root, never kept by a cache, so a new
// version reaches every browser the next time it checks
// (source/node.ts, `cacheControl`).

// Safari, and every browser on an iPhone, takes notifications away from a
// site whose push shows nothing, so there a push is always shown
const WEBKIT =
    /AppleWebKit/.test(self.navigator.userAgent) &&
    !/Chrome|Chromium|Edg|Android/.test(self.navigator.userAgent)

// Where a notification opens when its message names nowhere of the site's
const HOME = "/admin"

// A new version takes over as soon as it's installed, rather than waiting
// for every tab of the old one to close: it keeps nothing, so there's
// nothing for the two to disagree on
self.addEventListener("install", () => {
    self.skipWaiting()
})

self.addEventListener("activate", (event) => {
    event.waitUntil(self.clients.claim())
})

self.addEventListener("push", (event) => {
    event.waitUntil(show(read(event.data)))
})

// A push's message (`PushMessage`, backend/push/send.ts), or null for one
// that isn't
function read(data) {
    try {
        const message = data?.json()
        return typeof message?.title === "string" ? message : null
    } catch (error) {
        console.warn("A push wasn't a message", error)
        return null
    }
}

// How long a page has to answer, in milliseconds
const ANSWER_MS = 500

// Whether a window is showing the admin, which only its page can say: its
// `url` is the address it was opened at, whatever page it has moved on to
// since without loading again, so a tab that logged in still says
// `/login`, and one that went on to a public page still says `/admin`.
// The admin answers (source/frontend/notifications/index.ts), and a public
// page never does.
function showsAdmin(window) {
    return new Promise((resolve) => {
        const { port1, port2 } = new MessageChannel()
        const answered = (shows) => {
            clearTimeout(waiting)
            port1.close()
            resolve(shows)
        }
        const waiting = setTimeout(() => answered(false), ANSWER_MS)
        port1.onmessage = () => answered(true)
        window.postMessage({ type: "in-front" }, [port2])
    })
}

// The first of these windows to answer that it's showing the admin, all
// asked at once, so the admin answering never waits on a page that won't,
// or undefined once none has in time
function showingAdmin(windows) {
    return Promise.any(
        windows.map(async (window) => {
            if (await showsAdmin(window)) {
                return window
            }
            throw new Error("Not the admin")
        })
    ).catch(() => undefined)
}

// Shows a message unless the admin is open and in front, where whoever's
// looking sees it already: a public page, even in front, doesn't show the
// team's updates. A test always shows, since it's sent from the app
// (backend/push/routes.ts), and so does every push in Safari.
async function show(message) {
    if (message === null) {
        return
    }
    await setBadge(message.badge)
    if (!WEBKIT && message.tag !== "test") {
        const windows = await self.clients.matchAll({
            type: "window",
            includeUncontrolled: true
        })
        const in_front = windows.filter((window) => window.focused)
        if ((await showingAdmin(in_front)) !== undefined) {
            return
        }
    }
    // Showing one again with the same tag alerts again, rather than
    // replacing it silently; Chrome refuses that without a tag, and would
    // show nothing
    const tag =
        typeof message.tag === "string" && message.tag !== ""
            ? message.tag
            : undefined
    await self.registration.showNotification(message.title, {
        body: message.body,
        tag,
        renotify: tag !== undefined,
        icon: "/icon-192.png",
        data: { url: message.url }
    })
}

// The number on the app's icon, where the device shows one (an iPhone's
// Home Screen, an installed app on a computer), when the message carries
// one: 0 clears it, and a message without one leaves it as it is
async function setBadge(badge) {
    if (typeof badge !== "number" || !("setAppBadge" in self.navigator)) {
        return
    }
    try {
        if (badge > 0) {
            await self.navigator.setAppBadge(badge)
        } else {
            await self.navigator.clearAppBadge()
        }
    } catch (error) {
        console.warn("The app's badge wasn't set", error)
    }
}

self.addEventListener("notificationclick", (event) => {
    event.notification.close()
    event.waitUntil(open(destination(event.notification.data?.url)))
})

// Where a notification opens: the address its message named, only ever
// on this site, or the admin, with `from=push`, which the pages' script
// keeps on the page's view as `opened_from` (frontend/visitors/)
function destination(url) {
    const origin = self.location.origin
    const home = new URL(HOME, origin)
    let target = home
    // Not `URL.canParse`, which an iPhone before iOS 17 doesn't have
    try {
        if (typeof url === "string") {
            const named = new URL(url, origin)
            target = named.origin === origin ? named : home
        }
    } catch {
        target = home
    }
    target.searchParams.set("from", "push")
    return target.href
}

// The window showing the admin, brought forward and told where to go,
// which it does without loading again (frontend/notifications/index.ts),
// or a new window there, when none says it's showing the admin: a tab
// that logged in since it opened is the admin's, and one that went on to a
// public page isn't, whatever its address says, so a public page is never
// taken anywhere
async function open(url) {
    const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true
    })
    const admin = await showingAdmin(windows)
    if (admin === undefined) {
        await self.clients.openWindow(url)
    } else {
        await admin.focus()
        admin.postMessage({ type: "open", url })
    }
}
