# Visitors

What visitors view, click and run into on the site's pages, kept as
events in the app's own database, where the site's own analytics reads
them (`backend/visits/README.md` has what's kept, for how long, and how to
read it). The app's server records what only it knows, like a sign-up,
beside them.

It's a small script of the app's own, not a third party's, and it **sends
only to the app's own address**: `POST /api/visits`, same-origin, as
JSON, like any call to the app's API. The app's server adds who the
visitor is and keeps the batch (`backend/visits/`): no other service
sees it. An ad blocker sees nothing to block: no other site is called,
and no file, folder or address the browser asks for holds `analytics`,
`track`, `collect`, `pixel` or `beacon`.

**The script keeps nothing on the device**: no ID, no visit, no answer
to the banner, and no queue of waiting events, which live in the page's
memory only. Safari deletes whatever a page's script stores after a week
without a visit, so what has to last is a cookie the app's server sets
instead, which no script can read (below).

## The team's own test links

For every test or preview, give the tester a direct site page with
`?tracking_exclude=1` (or `&tracking_exclude=1` before any # fragment).
Open it first in your own test browser before checking a live site.
Wait for the parameter to disappear. It grants no access. The site keeps
visits for audit but excludes this browser and its earlier visits under
the same visitor ID from visitor reports. The team cookie renews for
400 days on visits. Clearing cookies, expiry or a different browser may
require opening the link again. Never put it in an ad, a customer email
or a real prospect's link. It can hide that person's visits and ad
conversions. It does not prevent real submissions, messages or payments.

**`exclude.ts` starts testing mode before anything of the page's runs**:
`router.tsx` waits for it, so no loader, advertising script or recorder
starts first. The page can't be pressed meanwhile, from before it's drawn:
a line in every page's head (`CLOSE_UNTIL_MARKED`, `routes/__root.tsx`)
closes one whose address has the parameter, so a link followed while the
page's scripts still load, or if they never do, can't open a page that
counts. It asks the server
to mark the browser (`POST /api/visits/exclude`), and again to see that
the browser kept the cookie, then takes the parameter out of the address.

**When it can't, the page stays closed**, with a message in its place that
says what to do and a Try again button (`not-started.ts`), so a test is
never counted as a customer's visit, and nothing is recorded meanwhile. It
tells two cases apart: a browser that didn't keep the cookie, and a server
that failed, couldn't be reached, or didn't answer in 20 seconds. The
message is drawn with nothing of the app's, which may not have loaded, and
in the site's own colors when they have. `startTestingMode` then never
resolves, rather than throw: React would take the message away with the
page, and leave it empty.

## When it runs

- **Only in a browser.** The root route starts it from an effect
  (`routes/__root.tsx`), which never runs in the prerender, and every
  function here does nothing on the server.
- **On every page, from the first visit.** Whether anything is kept is
  the server's to decide: the script waits for nothing, and needs no key
  or account anywhere.
- **A dev server keeps what its pages send** in the checkout's own
  database, like a build in production's, so a report can be built on
  real rows before it ships (`pnpm database:seed` adds sample visits).
  It places no visitor, since only Railway names a location database
  (`backend/visits/README.md`, "Where a visitor is").

## What's recorded

| Event        | When                                                                                                              | Properties                                                                                                                                                                                                                                                                                                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `view`       | Each page the router resolves, the first one once, and a page opened from somewhere, like a notification          | `title`, the page's; `viewport`, the window's size, like `390x844`; `opened_from`, when its address says (`?from=push`). On the first: `referrer`, the other site's hostname; every `utm_` parameter in the address, the first ten; a click ID (`gclid`, `gbraid`, `wbraid`, `fbclid`, `msclkid`, `ttclid`, `li_fat_id`); `screen`, like `1920x1080`; and `language`, like `en-US` |
| `leave`      | Leaving a page: another page, or the page hiding or closing                                                       | `scroll`, how far down it was scrolled (0 to 100); `visible_ms`, how long it was visible; `active_ms`, how long of that it was read; `sections`, each part seen and for how long; and how fast it was: `lcp_ms`, `cls` and `inp_ms`                                                                                                                                                |
| `click`      | A link, a button, a menu's item, a tab, a choice, a switch, a checkbox, or anything `data-track`                  | `target`, its `data-track` or else its tag; `text`, its label or what it shows; a link's `href`; `section`, the part of the page; and on a public page, where: `x` and `y`, `viewport` and `viewport_class`                                                                                                                                                                        |
| `rage-click` | Three or more clicks in one place, each within 700 ms of the last, anywhere: once a burst                         | What a `click` says of the first, and `clicks`, how many                                                                                                                                                                                                                                                                                                                           |
| `dead-click` | A click on what looks clickable that did nothing within a second: once for that second's clicks                   | What a `click` says, and `clicks`, how many                                                                                                                                                                                                                                                                                                                                        |
| `error`      | An uncaught error, a rejected promise, or an image, a script or a stylesheet that didn't load, ten a page at most | `kind`: `error`, `rejection` or `resource`; `message`; and where: `source`, `line`, `column`                                                                                                                                                                                                                                                                                       |

A `leave`'s `visible_ms` is also what tells a person from a headless
browser, which never sends one: a visit under a second with no time
visible, no click and none of the app's own events a person does is a
robot's, kept and left out of every report (`backend/visits/README.md`,
"Robots"). So is one whose `screen`, in CSS pixels, is one only a robot
has, and one whose every page was left with a `visible_ms` of exactly 0,
however long it stayed and whatever it clicked, unless something else says a
person was there. A page never on screen says exactly 0: one opened behind
another counts from when it's first shown, as does one the browser drew
ahead of time. An event of the app's own that the page sends as it loads,
with nobody doing anything, is listed there too.

**A page come back to is viewed again.** After 30 minutes with nothing from
the visitor (`RETURN_AFTER`, `record.ts`), the first thing they do on a
page still open, a press, a touch, the wheel or a key, sends its `view`
again, with the page's `title` and `viewport`, `returned: true`, and nothing
of where they first came from: the server counts what follows as a new
visit, which would otherwise have no page. Moving the pointer, the page
scrolling by itself and a key held with Ctrl, Command or Alt don't count,
since a tab only passed through does those, so a tab shown for a moment is
viewed by nobody. A page left showing all that time sends its `leave`
first.

Each has its page's path and when it happened, and nothing of who the
visitor is: the server adds that, and works out their visits itself, a
new one after 30 minutes with nothing happening. A page whose tab is
hidden and comes back has a `leave` each time it's left, each with what
happened since the last: the time it was visible and read, the parts
seen, and how fast it was; `scroll` is the deepest so far. A
change to only the query or the fragment isn't a new page. Everything
stays within what the server takes: at most 32 properties, and a string
of at most 1,000 characters.

A batch goes every five seconds while there's something to send, at
most 100 events and 32 KB a call, and as the page hides, what's left goes
with `keepalive`, which outlives the page. A batch the app's server
couldn't take (no network, or a 5xx while it's down or deploying) is
tried again, waiting longer each time, up to five minutes, and once more
with `keepalive` as the page hides; one it refused (a 4xx, like the 429
a network past what a day allows is answered, `backend/visits/README.md`)
is dropped. A
page holds at most 500 waiting, in its memory, and drops the oldest past
them: what hasn't gone when the page closes is lost. The server keeps a
batch whole or not at all, so one it couldn't keep, like while its
database is down, comes back as a 5xx and is sent again.

**Each event has an ID, and is kept once.** A batch whose answer never came
may have been kept all the same: a visitor who moves to another page while
one is on its way cancels it, and it goes again as the page hides. So each
event gets a random UUID as it happens (`utilities/primitives/uuid.ts`), the
same each time it's sent, and the server drops one it has
(`backend/visits/README.md`, "Sent twice, kept once"). It's in the page's
memory only, and says nothing of the browser.

A batch sent as the page hides, with `keepalive`, isn't sent again as the
page is then left: Chrome fails its request, but delivers it all the same.
With no answer it goes again only if the page is still there a while after,
or comes back. Chrome
also repeats a request itself when its connection drops, which no page sees,
so it's the server that makes sure.

### How long a page is read: `active_ms`

`visible_ms` counts a tab left open in front of someone who's gone.
`active_ms` counts only the time the page was visible and the visitor had
typed, scrolled, pressed or moved the pointer in the 15 seconds before
(`ACTIVE_FOR`, `record.ts`); landing on a page and coming back to it count
as doing something.

### The parts of a page: `data-section`

**A part of a public page is named by its `data-section`**, lowercase
words joined by hyphens, like `hero`, `pricing` or `faq`, on the element
that holds it:

```tsx
;<section data-section="pricing">…</section>
```

A part counts as seen while at least half of it is in the window, or it
fills half the window, which a part taller than two windows only ever
can. A `leave`'s `sections` lists each part seen since the last leave, in
the order they came, with its whole seconds, like `hero:12,pricing:4,faq:0`,
at most 1,000 characters. A click and a rage or dead click say the part
they were in (`section`). A name that isn't one is ignored.

### Where a click was

On a public page, a pointer's click keeps where it was: `x` and `y`, a
percentage of the page's width and height from its top left, rounded to
the nearest one, the window's `viewport`, and `viewport_class`, `mobile`
under 768 pixels wide, `tablet` under 1,024 and `desktop` past, since a
page is laid out differently on each. A Galaxy Fold is `mobile` folded
(339 wide) and `tablet` open (708), as its User-Agent can't say. A click
from the keyboard has no place, and **nothing on a dashboard keeps one**:
a page with `data-private` anywhere on it isn't public.

### Rage and dead clicks

Both are worked out in the browser, so a plain click on a page's text or
picture is never sent, only what one tells:

- **A rage click** is three or more clicks within 24 pixels of the first,
  each within 700 ms of the last (`BURST_GAP`, `BURST_REACH`, `record.ts`),
  on anything, sent once the burst ends, or as the page hides, with how
  many there were.
- **A dead click** is a click on what looks clickable that did nothing
  in the second after (`browser.ts`): a button, a menu's item, a link
  to `#`, anything with a pointer for its cursor, or a picture. Nothing
  on the page changed but its own `data-` state, the address stayed the
  same, nothing else took the focus, the window kept it, and no field
  said it was invalid. A link that goes somewhere, a field, and a click
  with a key held, which opens a tab, are never watched. More clicks on
  it in that second are one dead click, with how many.

### How fast a page is

A `leave` carries Google's web vitals where the browser measures them
(Chrome, Edge and Firefox for some; Safari for few), each for what
happened since the last leave:

- **`lcp_ms`**, the largest paint, once, on the first leave of the page
  the visitor landed on after it painted, since a page the router draws
  has none.
- **`cls`**, how much the layout moved by itself: the worst window of
  shifts, a window closing after a second with none or five seconds in,
  leaving out a shift just after the visitor did something. 0 where the
  browser measures shifts and there were none, and absent where it
  doesn't.
- **`inp_ms`**, how long the slowest interaction took to show its result,
  leaving out one in fifty, absent with none.

A report takes the 75th percentile of each, as Google does.

### A page opened from a notification: `opened_from`

A team member's notification opens the admin at its address with
`?from=push` (`public/service-worker.js`), which the page's view keeps as
`opened_from`, a view of its own even when the admin was already showing
that page. Any address can say where it was opened from with `from`, a
lowercase word or two, like a text's link `?from=text`.

## What's never recorded

- **A query string or a fragment**, in a path, a link or an error, which
  can hold a token or an address. A page's path is `location.pathname`.
  Only the landing's `utm_` parameters and click IDs are read from its
  address.
- **Anything typed**: a field's value is never read, and a click on a
  field keeps no text.
- **Anything shaped like an email address**, in a title, a click's text,
  a campaign or an error's message: it becomes `[email]`.
- **The text of anything inside `data-private`**, like the dashboard,
  which shows people's names and the business's data
  (`routes/admin/route.tsx`). Its clicks still count, by `target` and
  `href`.
- **A click inside `data-untracked`**, which isn't the visitor's own,
  like the toolbar the business's own people see (`components/toolbar/`).
- **Where on a dashboard a click was**: a place is kept on a public page
  only.
- **What a page looks like**: no recording of the screen, no video of a
  visit, and no copy of the page. What a visit did is its events, in
  order.
- **Anything sent to another site**: every event goes to the app's own
  `/api/visits`, and nowhere else.
- **Who's logged in, from the page.** The server adds their user ID to
  every batch from its own session (`backend/visits/routes.ts`), and
  keeps it only of a visitor the site remembers.
- **The visitor's `User-Agent`**, or **the IP address of one the site
  doesn't remember**. The server reads their country and what they're on
  from them, and keeps neither. A remembered visitor's address is kept on
  their visit, for 90 days (`backend/visits/README.md`).

## Remembering a visitor

**`visitor_mode`, in the app's settings (`source/utilities/settings/`),
is the owner's choice**, which the owner's setup asks about. The server applies it to
every batch, by what the visitor answered and the country of their IP
address, and decides whether the site remembers them and whether the
page asks them:

| Mode                    | Remembered                                                                      | Asked                   | For                                  |
| ----------------------- | ------------------------------------------------------------------------------- | ----------------------- | ------------------------------------ |
| `remember`, as it ships | Everyone who hasn't declined                                                    | Nobody                  |                                      |
| `ask-in-eu`             | As `ask` where GDPR applies, or the country is unknown; as `remember` elsewhere | As `ask`, there         | A business outside the EU that cares |
| `ask`                   | Whoever accepted                                                                | Whoever hasn't answered | A business based in the EU           |
| `never`                 | Nobody: the server sets no cookie                                               | Nobody                  |                                      |

GDPR applies in the EU, the EEA and the UK. The country comes from the
visitor's IP address, in a database the server downloads from DB-IP and
holds itself, on Railway only (`backend/visits/README.md`, "Where a
visitor is"). A dev server's visitors, and anyone else the server can't
place, are of an unknown country, so `ask-in-eu` asks them.

A remembered visitor is a lasting ID, a UUID, in the `visitor` cookie,
which the server sets and renews with each batch of theirs. Their events
are kept under it, so their visits join up across days, with whoever
they're logged in as, and each visit with their IP address, for 90 days.
A visitor who isn't remembered has no `visitor` cookie, and the server
clears one they had: they're counted as one visitor a day, by a hash that
can't be made again once the day is over, with no user or address beside
it.

| Cookie            | Holds                                             | Set by                                     |
| ----------------- | ------------------------------------------------- | ------------------------------------------ |
| `visitor`         | Their lasting ID, a UUID                          | `/api/visits`, for a visitor it remembers  |
| `visitor_consent` | `given` or `declined`: their answer to the banner | `/api/visits/consent`, when they answer it |
| `visitor_team`    | `team`: one of the team has logged in here        | `/api/auth/verify`, and each team's batch  |

All three are `HttpOnly`, `SameSite=Lax`, `Path=/`, for 400 days (the longest
Chrome keeps one) from when they were last set, and `Secure` everywhere
but plain http on this computer or a dev server (`backend/visits/cookies.ts`).
`visitor_team` is set whatever the site remembers of its visitors, since
it says nothing of a visitor: only that the browser is the business's
own, whose visits, logged out as much as in, every report leaves out
(`backend/visits/README.md`, "The team's own").

**The banner** (`components/site/consent-banner.tsx`, drawn by the root
route on every page, the dashboard's too) shows when the server's latest
answer to a batch said `ask: true`. It links the site's privacy policy
when the app's settings say where it is (`privacy_page`,
`utilities/settings/`), and the template ships none, so a site that asks
sets it once it has one. Accept and Decline post the answer to
`/api/visits/consent` and hide it. Declining clears the `visitor` cookie
at once; after accepting, the next batch's answer sets it. A batch the
server answered before it had the answer can't bring the banner back,
but one after an answer it didn't keep does, so the visitor is asked
again.

Nothing on the page lets a visitor change their answer: a link that does
would call `answerConsent()` from `index.ts`.

## Naming a click: `data-track`

Tailwind's classes say nothing about what a button is for, so a click is
named by its `data-track`, on the link or button itself:

```tsx
;<a href="/book" data-track="book-a-call">
    Book a call
</a>
```

Without one, a click is named by its tag (`a`, `button`), with its text.
**On the dashboards every clickable has one**, `<screen>-<action>`, since
inside `data-private` a click keeps no text, and
`components/dashboard/tests/naming.test.ts` fails a file with one that
hasn't (`components/dashboard/README.md`, "Every click has a name").

## The app's own events: `track()`

```ts
import { track } from "@/frontend/visitors"

track("booked-a-call", { plan: "monthly", seats: 3 })
```

A name is lowercase words joined by hyphens, at most 64 characters, and
not one of the six above (`SCRIPT_EVENTS`, `utilities/visitors.ts`); properties are flat, at most 32, each a
string of at most 1,000 characters, a number, a boolean or null. One
that doesn't fit is dropped with a warning in the console. They go like
the script's own, for every visitor, and are kept under whoever the
server says the visitor is. What has to count even when a page can't send
it, like a sign-up or a payment, the server records itself (`recordEvents`
in `backend/visits/record.ts`), in the feature where it happens.

**One a component says as it's drawn, from an effect, says `drawn`**, like
a form's `form-loaded`:

```ts
track("form-loaded", { form }, { drawn: true })
```

On a page reached by a link, the router draws the page, whose effects run,
and only then says it's resolved, which is when its view is recorded. Until
then the recorder is still on the page before, so an event from an effect
would be that page's. With `drawn`, it waits for the new page's view and is
recorded after it, with that page's path. One said as a page is
taken away, like `form-left`, leaves it out: it's the page before's.

## In this folder

- `index.ts`: what the app calls: `startVisitors`, `track`, and the
  banner's `askingConsent`, `onAskingChange` and `answerConsent`.
- `record.ts`: the recorder, which turns what the browser says into
  events and sends them, with the clock and the senders handed to it, so
  its tests run in Node: the time a page is read, the parts seen, the
  vitals and the bursts of clicks among it.
- `browser.ts`: the recorder wired to the page and the router, and the
  calls to `/api/visits` and `/api/visits/consent`, through the API's
  typed client: the listeners, the observers of a page's parts and its
  vitals, and the watch for dead clicks.
- `describe.ts`: what an event says about a page, a landing, a click and
  where it was, a page's parts or an error, scrubbed.
- `queue.ts`: the batches, in memory.
- `tests/`: the recorder, the batches and the scrubbing, in Node.

What a page sends is checked by the same schemas on both sides
(`utilities/schemas/visits.ts`).
