# Notifications

How the app tells someone on the team that something needs them, on their
phone's lock screen or in their computer's corner, even with the app
closed: **Web Push**, the browser's own notifications, through each
browser's push service (Google's for Chrome and Android, Apple's for
Safari and every iPhone, Mozilla's for Firefox, Microsoft's for Edge on
Windows). No other service, no account and nothing to set up: the server
signs each one with a key pair it keeps itself.

The template sends none of its own but the test on the account page. A
feature with news for someone calls **`notify`** from a step of its
workflow. How someone turns them on, an iPhone's Home Screen step among
it, is in `source/frontend/notifications/README.md`.

## Sending one

```typescript
import { notify } from "@/backend/push/notify"

// In a workflow (backend/workflows/README.md), once the write it's about
// has landed
await context.step("tell-assignee", () =>
    notify(context.database, [order.assignee_id], {
        title: "New order",
        body: `${order.customer_name} booked a detail for Friday`,
        url: `/admin/orders/${order.id}`,
        tag: `order-${order.id}`
    })
)
```

`notify(database, user_ids, message)` sends `message` to every browser each
of these people turned notifications on in, while they're on the team (a
deactivated user gets none), five at a time, and answers how many went
where: `{ sent, gone, failed }`, which the step returns as it is.

- **`title`** and **`body`**: what the notification says. Short: a phone
  shows a line or two.
- **`url`**: where clicking it opens, a path on the site, like
  `/admin/orders/1`. The admin's window, if one is open, goes there without
  loading again; otherwise a new one opens there. An address on another
  site opens the admin instead.
- **`tag`**: what it's about. A second notification with the same tag
  replaces the first on the device rather than piling up, so give each
  thing its own (`order-<id>`), and a step that runs again doesn't show it
  twice. `test` is the account page's, which always shows.
- **`badge`**, optional: a number for the app's icon, where the device
  shows one (an iPhone's Home Screen, an app installed on a computer). `0`
  clears it, and leaving it out leaves it as it is.

**It never throws.** A notification that doesn't go out is logged, and
whatever it was about is still in the app, so the step is never tried
again over it, and the workflow goes on. Each one is kept by its push
service for a day while the device is off (`TTL`), and sent as urgent, so
a phone that's asleep shows it at once.

**Who to tell is the feature's to work out**: the person something's
assigned to, everyone whose role reaches an area (`users` and
`allows()`, `utilities/permissions/`), the owner. Look them up in the
step before, or in the same one, and hand `notify` their user IDs.

A test, or anything that mustn't reach a push service, hands `notify` a
sender of its own as its fourth argument: `keptPushes()`
(`tests/support/kept.ts`) keeps what it's handed, and answers `gone` or
`failed` for the endpoints it's given. `testApi()` puts one on every
route's `context.var.push`, and what it kept on `pushed`.

## Turning them on and off

A browser subscribes with its push service using the server's public key,
then hands the server where it takes pushes and its keys. Each route is
the logged-in person's own, about the browser they're in, and only a
browser calls them (`inBrowser`): a token never turns notifications on, so
one that leaks can't have someone's sent to another browser.

| Route                           | What it does                                                                                                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/push/key`             | The server's public key, `{ public_key }`, which a browser subscribes with                                                                                                               |
| `PUT /api/push/subscription`    | Notifications on in this browser, `{ endpoint, keys: { p256dh, auth } }`, for whoever's logged in, while this session lasts: one someone else turned on is theirs now                    |
| `DELETE /api/push/subscription` | Off in this browser, `{ endpoint }`: only its own person's, and already off is off. Logging out does it first                                                                            |
| `POST /api/push/test`           | A test notification to this browser, `{ endpoint }`: 404 `not-found` when it isn't theirs, 410 `gone` when its push service dropped it, which forgets it, 502 `failed` for anything else |

**Only a push service's address is taken**: `https`, on Google's,
Mozilla's, Apple's or Microsoft's push service (`PUSH_SERVICES`,
`routes.ts`), so the server only ever sends to one of them, never to an
address someone chose. A key is URL-safe base64, as browsers write them.

## What's kept

Both in the `internal` schema (`database/schema/foundation.ts`):

- **`internal.push_keys`**: the server's VAPID key pair, a row named
  `vapid`, made the first time it's needed (`keys.ts`'s `pushKeys`), so
  there's no key to set on Railway, and every server, the old and new
  deployments alike, signs with the same one. Two servers asking at once
  the first time both insert, and keep whichever landed first. Its subject,
  the address a push service can reach the sender at, is the app's own
  origin, the domain Railway gives it (`vapidSubject`). Deleting the row
  makes a new pair, and every browser's subscription is made again with it
  the next time its person opens the admin.
- **`internal.push_subscriptions`**: each browser that's on, by its
  endpoint, with its person, the session it was turned on in
  (`session_hash`, the session's `token_hash`) and its keys. A browser
  gets notifications only as long as that session lasts: the row goes with
  it (`on delete cascade`), however it ends, logged out there, logged out
  from another browser's account page ("Where you're logged in"), someone
  else logging in there, cleared away once it has run out, or its person
  taken off the team or their slug listed with a new address
  (`backend/users/sync.ts`). It goes too when they turn them off, when its
  push service says it's gone (404 or 410), and with its user. Logging in
  there again turns them back on for whoever did, as the admin opens
  (`keepPushCurrent`, `frontend/notifications/push.ts`).

The endpoint is the browser's secret, since anyone holding it and its keys
can send to it, so it's never logged: a failure logs its push service's
host, what the service answered, and what the notification said, each link
in it cut to its site.

## Files

- `notify.ts`: `notify`, and `sendOne`, one browser, which the test
  notification sends with.
- `send.ts`: `sendWebPush`, the web-push package's send, which
  `context.var.push` is on the server, and `PushMessage`, what a
  notification carries.
- `keys.ts`: the key pair and the subject.
- `subscriptions.ts`: keeping, forgetting and finding a browser.
- `routes.ts`: the routes above.
- `public/service-worker.js`, at the site's root: what shows a push on the
  device, and opens the app when it's clicked.
