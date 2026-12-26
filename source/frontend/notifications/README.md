# Notifications

The browser's side of the team's notifications: turning them on and off
in a browser, a test, and what shows them on the device. The server sends
them (`backend/push/README.md` has how the app sends one, with `notify`,
and what's kept). Each browser is on or off by itself, for whoever's
logged in on it, so someone who wants them on their phone and their
computer turns them on on each.

## Turning them on

On the account page (`/admin/account`), **Notifications** says where they
stand in this browser, from `pushState()` (`push.ts`), and what to do:

| State           | What it means                                          | What the page offers                                                                                                                                       |
| --------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`           | They can be on here, and aren't                        | **Turn on notifications**: the browser asks, and once they allow it, this browser subscribes with its push service and the server keeps where to send them |
| `on`            | On in this browser                                     | **Send a test**, which shows within a moment, and **Turn off**                                                                                             |
| `blocked`       | They said no when the browser asked                    | How to allow them in the browser's settings for the site, after which the page offers to turn them on                                                      |
| `install-first` | An iPhone or iPad in Safari, or another browser on one | The Home Screen steps, below                                                                                                                               |
| `unsupported`   | A browser that can't show a site's notifications       | To use another browser, or their phone                                                                                                                     |

The browser asks only during a click, so nothing turns them on by
itself, and the question comes the moment they press the button.

**On an iPhone, notifications come only from the Home Screen** (iOS
16.4 and later). In Safari: tap **Share**, choose **Add to Home Screen**,
then open the app from the Home Screen, where its account page offers to
turn them on. It opens full screen, under the app's name and icon, from
the web app manifest (`utilities/manifest.ts`). Android and computers can
turn them on in the browser as it is, and can install the app the same way
if they want it in a window of its own.

**A gentle ask after logging in**, when the app's settings say to
(`ask_for_notifications`, `utilities/settings/`, off as the template
ships, since it sends none of its own): a small note in a corner, a moment
after the admin opens, once on each device, whatever the answer, with the
Home Screen steps on an iPhone in Safari, and once more when it's opened
from there (`components/dashboard/notifications-prompt.tsx`). An app that
sends notifications turns it on in its own settings.

**Logging out turns them off in that browser** first, so no one gets
notifications in a browser they've left (`queries/auth.ts`'s `logOut`),
and the server keeps a browser only as long as the session it was turned
on in, so logging a lost phone out from the account page's "Where you're
logged in" stops its notifications too, as does being taken off the team,
everywhere they had them (`backend/push/README.md`, "What's kept").

## What's here

- `push.ts`: everything that talks to the browser and the API, each never
  throwing: `serviceWorker()`, which registers the service worker once,
  `pushState()`, `turnOnPush()`, `turnOffPush()`, `sendTestPush()`, and
  `keepPushCurrent()`, which hands the server this browser again as the
  admin opens, for whoever's logged in now, and makes a subscription made
  with a key the server no longer has again with its current one.
- `device.ts`: an iPhone, and opened as an installed app.
- `index.ts`: for the screens. `usePush()`, where they stand, shared by
  everything that shows it and read again whenever the page comes back to
  the front, with turning them on and off and the test, and
  `useAppNotifications()`, the admin's side, mounted once behind login
  (`routes/admin/route.tsx`): the service worker registered, this browser
  kept in step, a clicked notification taking the admin where it points
  without loading again, and the service worker's question whether this
  tab is showing the admin answered (`answerInFront`, `push.ts`).
- `public/service-worker.js`, at the site's root: shows each push, unless
  the admin is in front, where whoever's looking sees it already. It asks
  the page in front, and only the admin answers: a tab's `url` is the
  address it was opened at, so it can't say which page shows now. A public
  page never hides one, and with no answer in half a second it's shown
  (Safari always shows one, since it takes notifications away from a site
  whose push shows nothing, and the test always shows). It puts a push's
  `badge` on the app's icon, and opens where a clicked one points, only
  ever on this site: in the tab that's showing the admin, asking every
  open tab the same way, or in a new one when none answers in half a
  second. A tab that logged in since it opened says `/login` but is the
  admin's, and one that went on to a public page says `/admin` but isn't,
  so a public page is never taken anywhere. It has no `fetch` handler, so
  it never stands between the app and the network, and it's never cached
  (`source/node.ts`), so a new one reaches every browser.

## Trying it

A dev server reaches Chrome, Edge and Firefox on this computer: turn them
on from the account page and **Send a test**. Apple's push service
refuses a sender at `localhost`, so Safari and an iPhone need the app
deployed. On a phone, open the deployed app, and on an iPhone add it to
the Home Screen first.
