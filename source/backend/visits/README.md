# Visits

The site's own analytics: what visitors viewed, clicked and ran into on
its pages, and what the server says happened, like a sign-up. **It's all
in the app's own Postgres**, and no other service has any part in it: the
pages send their events to the site's own address, the server keeps them,
and anything that reads them queries two tables.

| Kept in                           | What                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `analytics_visits`                | A visit a row: who came, from where, to which page, on what, and if they stayed                                     |
| `analytics_events`                | An event a row: a page's `view`, `leave`, `click`, `rage-click`, `dead-click`, `error` or its own, and the server's |
| `visitor-salt/today.json`, a file | Today's salt, in the Storage bucket, which counts visitors who aren't remembered                                    |

No screen shows them as the template ships. To look, ask the database:
production's in the Postgres service's Data tab on Railway
(`workbench/writing-code.md`, "By hand"), and a dev server's like this,
leaving the team's own visits out, and the robots' ("Robots", below):

```bash
pnpm database:sql "select country, count(*) as visits from analytics_visits where started_at > now() - interval '30 days' and not team and not robot group by country order by visits desc"
```

## A page's events: `POST /api/visits`

The pages' script (`frontend/visitors/README.md` has what it records, and
what it never does) posts its batches to `POST /api/visits`
(`routes.ts`). The route adds who the visitor is, from their cookies,
their session, `X-Real-IP` and `User-Agent`, and calls `recordVisit`
(`record.ts`), which decides whether the site remembers them, keeps the
events, and answers:

| `recordVisit` answers | The route                                                    |
| --------------------- | ------------------------------------------------------------ |
| `remembered: true`    | Sets the `visitor` cookie to their ID, or renews it          |
| `remembered: false`   | Clears a `visitor` cookie they had                           |
| `ask`                 | Answers the page `{ ask }`, which shows the banner when true |

Whom the site remembers is the app's `visitor_mode` (`utilities/settings/`),
applied by what the visitor answered the banner (their `visitor_consent`
cookie) and the country of their address (`whomToRemember` in
`visitors.ts`):

| `mode`      | Remembered                                                                      | Asked                   |
| ----------- | ------------------------------------------------------------------------------- | ----------------------- |
| `remember`  | Everyone who hasn't declined                                                    | Nobody                  |
| `ask-in-eu` | As `ask` where GDPR applies, or the country is unknown; as `remember` elsewhere | As `ask`, there         |
| `ask`       | Whoever gave their consent                                                      | Whoever hasn't answered |
| `never`     | Nobody                                                                          | Nobody                  |

GDPR applies in the EU's 27 countries, the EEA's other three (Iceland,
Liechtenstein, Norway) and the UK (`GDPR_COUNTRIES` in `location.ts`).

All of what `recordVisit` decides of a visitor is `decideVisitor`
(`visitors.ts`): never a bot, then their mode, answer and country as
above, and only under an ID their cookie holds, or would, so none in
`never` mode. A route that sets the `visitor` cookie before it keeps
their events, rather than by `recordVisit`'s answer, decides with it
first and follows that (`followAnswer` in `cookies.ts`), so the cookie
and what's kept agree.

What's kept of whoever sent a batch:

- **A remembered visitor** is the ID in their `visitor` cookie, so their
  visits join up across days, with the user they're logged in as, and
  each visit with their IP address as it started, for 90 days ("How long
  it's kept", below).
- **A visitor who isn't remembered** is a hash of their network, their
  `User-Agent` and a salt that's replaced each UTC day (`visitors.ts`).
  They count as one visitor that day, and can't be told from anyone after
  it. No user and no address is kept beside the hash, which either would
  undo.
- **Where they were, and on what**: the country of their address
  ("Where a visitor is", below), and their device (`mobile`, `tablet` or
  `desktop`), browser and OS, from their `User-Agent` (`browsers.ts`).
- **Never their `User-Agent`**, of anyone: it's read as the visit starts
  and dropped, as a visitor's address is when the site doesn't remember
  them.
  That's this database. Railway's logs and traces are another place:
  each request's span carries the address it came from and its
  `User-Agent`, a visit's among them, whatever the site remembers, and so
  does the log of a batch that's refused, with the batch, for as long as
  Railway keeps them (workbench/writing-code.md, "Logging and tracing").
- **Nothing of a bot**, by its `User-Agent` (`isbot`), or of a browser that
  sends none: the batch is answered and dropped.
- **Whether it's the team's**: a visit is `team` when it's one of the
  team's browsers, logged in or not, whether or not the site remembers
  them ("The team's own", below). It says only that, never who, so it's
  kept beside the day's hash too: the team are the business's own
  people, whose logins it keeps anyway, and a report of the site's
  visitors leaves them out by it (`where not team`). Their visits and
  events are kept as anyone's, for whatever looks at how the team uses
  the site and the admin.

An event's time is the browser's, corrected by how far its clock is off
(the batch's `sent_at` against the server's clock), and never in the
future. One more than a week old isn't kept.

**A batch is kept whole or not at all**, in one transaction. A database
that's down fails it (500), and the page sends it again
(`frontend/visitors/README.md`).

### Sent twice, kept once

A page sends a batch again when its answer never came, though it may have
been kept: a visitor moving to another page mid-send is enough, and a
browser may repeat a request itself when its connection drops. Each event
comes with an ID of its own (`id`), which its row is kept under, and one
kept already is dropped before anything is worked out, so it never counts
twice or starts a visit, however late it comes. An event with no ID, from a
page opened before events had one, can't be told, and is kept.

A browser on its first page has no `visitor` cookie until an answer sets
it, so the two copies of a first batch come as two visitors. The second is
kept under the first's, and its answer sets the cookie to that, or the
visitor's landing page, and the ad they came from, would stay with someone
who's never seen again (`firstCopysVisitor`, `record.ts`). That's by the
batch's own events, kept in the last half hour, for a browser that sent no
cookie, and only when the site remembers visitors.

What was kept twice before events had IDs stays: nothing marks a repeated
`view` or click as one.

## How much one network may send

`/api/visits` is the one route anyone may write through, so each batch is
counted against its network's day before anything is kept (`limit.ts`,
with `countAttempt` from `backend/rate-limits/`), by its network as login
counts one: an IPv4 address, or an IPv6 address's /64.

| What                   | How much                                                                 |
| ---------------------- | ------------------------------------------------------------------------ |
| A network's day        | 20,000 (`PAGE_EVENTS_A_DAY`), a day from its first batch                 |
| What a batch counts as | Its events, or its kilobytes when that's more (`batchCost`)              |
| Not counted            | The team, logged in, and a bot, whose batch is dropped anyway            |
| Counted                | A team's browser logged out, whose cookie anyone could set               |
| Past it                | 429 `too-many`, with `Retry-After` and `retry_after`; nothing of it kept |
| Logged                 | Once, as a network goes past, with its IP address                        |

A visit is a few dozen events, so a day is hundreds of visits from one
address, a café's or an office's, and the team, who use the site most,
aren't counted at all. A page that's refused drops the batch, as it does
any 4xx, and the visitor sees nothing. A script, though, can add at most
about 20 MB of events from one address a day, where without it each
request could carry 64 KB. What it doesn't stop is a script on many
addresses at once, which only a ceiling for the whole site would, at the
cost of the site's analytics going dark for everyone. A business that
needs more for one address, like a campus café's, raises the constant.

## A visit

A visit is one visitor's events until 30 minutes pass without one
(`VISIT_GAP`), or until it holds 5,000 (`EVENTS_A_VISIT`). Each event
joins the visit of the one before it, already kept or in the same batch,
or starts a new one. One visitor's batches are taken in turn (an advisory
lock on the visitor), so two tabs' join one visit.

The 5,000 is for a visit that's never left: a visitor's ID is whatever
their cookie says, so a script can send to one ID from anywhere, and
every batch works its visit out again from all of its events (below).
Past 5,000 a batch costs no more than that, and a visitor would need an
event every six seconds for eight hours without a break to reach it.

Each time a visit gets more events it's worked out from all of them again
(`summarize.ts`), in the same transaction, so it says what its events do
whatever order they arrived in:

| Column                                                                | What it says                                                                                                       |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `started_at`, `ended_at`                                              | Its first event and its last, late ones aside. How long it lasted is `ended_at - started_at`                       |
| `views`, `clicks`                                                     | How many pages it viewed, and links and buttons it clicked                                                         |
| `bounced`                                                             | One page viewed at most, and nothing clicked                                                                       |
| `robot`                                                               | A robot's, by what it did, its screen or nobody seeing it, which every report leaves out ("Robots", below)         |
| `landing_path`, `exit_path`                                           | The first page it viewed, and the last                                                                             |
| `referrer`                                                            | The other site's hostname, as the landing said                                                                     |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content` | The campaign in the landing's address                                                                              |
| `ad_network`                                                          | The ad network whose click ID the landing's address carried: `google`, `meta`, `microsoft`, `tiktok` or `linkedin` |

Beside them are who the visitor was (`visitor_id`, `anonymous`,
`user_id`, `team`, and a remembered visitor's `ip_address`), where (`country`,
`region`, `city`) and on what (`device`, `browser`, `os`), set as the
visit starts. A visitor who logs in during a
visit is on it from then on, and one of the team makes it the team's
for good, with every other visit of their browser's. `source/database/schema/foundation.ts` has every column.

`ad_network` says whose ad was clicked for every network but Meta: only
an ad's click carries Google's, Microsoft's, TikTok's or LinkedIn's
click ID. Meta's (`fbclid`) rides on every tap out of Facebook and
Instagram, a post's as much as an ad's, so `meta` says only that the
visit came from one of them. A Meta ad is told apart by the `utm_` tags
on its link, as any tagged link is.

### A tab closed late

**What only closes a page never starts a visit** (`late.ts`). A tab left
open sends its `leave` when it's closed, which can be an hour after anyone
last touched it. Kept as any event is, that would be a second visit, with
no pages, that never happened. So a closing event more than 30 minutes
from the event before it is handled apart:

- **It joins the visit that opened its page**: the visitor's latest view
  of the same path, at or before it, up to a week before (`CLOSES_WITHIN`).
  With none, it's dropped.
- **It's marked `late: true`** in its properties when that visit had ended
  by more than 30 minutes, which only the server says: one a page sends on
  a closing event is taken off.
- **It doesn't make the visit longer.** `ended_at` leaves late events out
  (`LAST_EVENT_AT`), and the next event starts a visit of its own as if the
  late one hadn't come, so it keeps its own source. A report that works out
  when a visit ended from its events leaves them out too.
- **Its reading time counts**, as any `leave`'s does: its `active_ms` is
  time someone read that page. So a page read for long with nothing else
  sent can have been read for longer than its visit lasted.

The closing events are `leave` and the app's own that `app.ts`'s
`APP_CLOSING_EVENTS` lists, like a form's `form-left`, sent as the page
hides.

Someone who comes back to an open tab after 30 minutes and does something
is on a new visit, which the page sends a `view` for, with `returned: true`
(`frontend/visitors/README.md`). A report that counts pages opened, not
returned to, leaves those out by it.

**Visits kept before this** are repaired by the `repair-late-visits` job
(`jobs.ts`, `backend/jobs/`), whose dry run says what it would do and
changes nothing: `POST /api/jobs/repair-late-visits` with `{"input": {}}`.
It:

- removes a closing event kept twice: the same visit, path and properties
  within 2 seconds, the first kept;
- joins each visit made only of closing events to the visits that opened
  their pages, by the rule above, and deletes the empty one, or deletes it
  with its events when no visit did;
- leaves alone a visit with anything a person did, one whose events are
  gone, and one that a row of the app's own names, in a column
  `APP_VISIT_REFERENCES` lists (`app.ts`), which the dry run counts.

## Robots

`isbot` drops a bot that says what it is, but a headless browser says
it's Chrome: it loads a page, runs its script, sends a `view` and
whatever the page sends as it loads, and is gone in a fraction of a
second, never sending a `leave`. Counted, a few of those a day turn a
small site's visits, bounces and time on the site into noise. Another
stays for a few seconds and clicks something, on a screen no real visitor
is expected to have. And an ad platform's reviewer opens an ad's page where
nobody can see it, runs its script, may scroll and click, and leaves, which
can be more of an ad's visits than its people's. **A visit is a robot's
when it was gone at once, its screen is a robot's, or nobody ever saw it**
(`robots.ts`), and never for where it came from.

**Gone at once** is under a second, with nothing in it a person's:

| A person's, which makes the visit theirs                    | Not, by itself                                     |
| ----------------------------------------------------------- | -------------------------------------------------- |
| A `leave` whose `visible_ms` is more than 0                 | A `view`, and a `leave` with no time visible       |
| A `click`, `rage-click` or `dead-click`                     | An `error`                                         |
| Any event of the app's own (`track()`), like `form-started` | One the app lists as sent by itself, in `./app.ts` |
| Lasting a second or more, from its first event to its last  |                                                    |

A page sends its `leave` as it's hidden, with how long it was visible,
so a person who lands and is gone in half a second still has one: only a
page that was never seen, or never left, has none.

**A robot's screen** is one of two, in CSS pixels, as the first
`view` of each page loaded says it (`screen`):

- **Exactly 800x600**, what a browser run by a script has unless it's told
  otherwise.
- **1000 pixels or more on its shorter side, on a visit that says it's an
  iPhone.** No iPhone has one, folded or not, and turning it changes
  nothing, since only the shorter side is asked. Android is left out on
  purpose: a phone plugged into a monitor says the monitor's size and may
  still say it's a phone, and an old app that opens pages inside itself
  may say its size in real pixels.

A visit whose pages say different screens is a robot's only when every one
is.

**Nobody ever saw it** when every page it viewed or clicked on was left, and
every `leave` says a `visible_ms` of exactly 0, which a page says when it was
never on screen, or for less than a millisecond
(`frontend/visitors/README.md`). Whatever else
happened on it, time passing, a scroll or a click, nobody was looking. It's
only what the pages say outright:

- **A page not left yet says nothing**, since someone may be looking at it:
  the tab a person is reading, with another opened behind it and closed
  unseen, or the page they were sent on to at once. So it takes a `leave`
  for each `view`, the same page open in two tabs among them, and for each
  page clicked on. One slips by: a tab left open from an earlier visit and
  closed unseen, while the same page is being read, stands in for it until
  the page being read is left.
- **A tab opened behind another and looked at later is a person's**: its
  `leave` has the time it was on screen. One closed without a look isn't
  counted, whoever opened it: nobody saw the site.
- **A `leave` that doesn't say says nothing**: one with no `visible_ms`, or
  one that isn't a number. One below 0 was on screen, as the computer's
  clock was set back.
- **An app that opens pages inside itself and always calls them hidden**
  would have its people marked, but for the signs below.

A robot's screen, or nobody seeing it, never marks a visit with **any sign
of a real person**:

- someone logged in on it, or one of the team ever on its browser (`team`);
- an event of the app's own a person does (`track()`), like
  `form-started`;
- an event the server recorded (`recordEvents`) with its `visitor_id`,
  from 30 minutes before the visit to 30 after, like a form sent. A
  visitor the site doesn't remember has no such ID, so only their page's
  own events say it, like `form-started`;
- whatever else the app knows, in `app.ts`'s `APP_KNOWN_VISITS`.

A click alone is no such sign, since these robots click. Nor is an event
of the app's own that only brings a visitor, listed in `app.ts`'s
`APP_ARRIVAL_EVENTS`. A visit marked for its screen, or as one nobody saw,
is unmarked as a sign comes, whether in its page's next batch, from the
server or by a login (`judgeVisitsAgain`, `summarize.ts`). One that comes
in the very moment a visit is being marked can be missed, and the visitor's
next batch, or `find-robot-visits`, puts it right.

- **It's decided as a visit is counted, never as it's kept.** A robot's
  events are kept as anyone's, and its visit with them, marked `robot`,
  which `summarize.ts` works out with the rest, so nothing is thrown away
  and a rule that changes can be worked out again.
- **Every report leaves them out**, beside the team's: `where not team
  and not robot`, or `BY_PEOPLE` from `robots.ts` in Drizzle, for visits,
  bounces, time on the site and funnels alike, and for a report over the
  events of the visits. A report that shows how much the site is hit by
  robots counts `BY_ROBOTS` in the same window, beside the people.
- **A visit still open reads as gone at once until its `leave` comes**, since
  a person still on the first page has sent only its `view`. As the page
  is left, the `leave` arrives, the visit is worked out again and it
  counts. A report of a window that's over is right once its pages are
  closed; one of what's happening now counts `byPeopleOrOpen(since)`,
  every visit with an event since `since` whatever it looks like so far,
  a robot's among them until `since` passes it.
- **An event of the app's own that a page sends as it loads**, with
  nobody doing anything, like a form's `form-loaded`, is listed in
  `app.ts`'s `APP_UNPROMPTED_EVENTS`; otherwise a robot that sends it
  counts as a person.
- **Visits kept before the rule was what it is** are put right by the
  `find-robot-visits` job (`jobs.ts`, `backend/jobs/`), which checks every
  visit whose events are all kept, 500 at a time, and changes only the marks
  that are wrong, either way. Its dry run counts just those. It deletes
  nothing.
- **A wrong mark is undone** with nothing lost, since the visit and its
  events are all still there. For one visit, set `robot` to false on its
  row: that holds until more of its events come or the job runs again. For
  a rule that's wrong, change it in `robots.ts`, deploy, and run
  `find-robot-visits`, which unmarks every visit the rule no longer calls a
  robot's.

## The team's own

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

The router waits for `POST /api/visits/exclude` to confirm `visitor_team`
before it starts, and never starts when it can't: the page shows why
instead (`frontend/visitors/exclude.ts`). Load advertising tags only after
this check, and honor the team flag.

**A browser one of the team has logged in on is the team's for good**,
and so is everything it did on the site, before they logged in and after
they log out: the owner trying the site's form logged out, to see what a
visitor sees, would otherwise count as a visitor who asked for a call.

- **As they log in**, `/api/auth/verify` sets the browser's
  `visitor_team` cookie (`cookies.ts`), which says only `team`, for 400
  days, whatever the site remembers of its visitors, since it says
  nothing of a visitor, and marks the team's every visit kept under its
  `visitor` cookie's ID (`markTeamVisits`, `team.ts`). Logging out leaves
  the cookie.
- **Each batch of a team's browser** is the team's: one of them logged in,
  or the `visitor_team` cookie, or a visit of theirs kept under the same
  ID or day's hash before, like a browser that logged in before the
  cookie was (`wasTeams`). Its visit is kept as the team's, and so is
  every other kept under the ID or hash (`markTeamVisits`), so a browser
  the site doesn't remember has its day's visits marked by its first batch
  logged in. The route sets the cookie again, so it lasts 400 days from
  the team's last visit.
- **Kept, never deleted**, as a robot's visit is: every report leaves it
  out by `where not team`, and a report of how the team uses the site
  reads it.
- **Anyone can set the cookie themselves**, which leaves only their own
  visits out of the reports: it logs no one in, and a batch with it is
  counted against its network's day as anyone's.
- **A browser the site doesn't remember** is the day's hash of its network
  and `User-Agent`, so one of the team on it marks that day's visits from
  the same network and browser, which the site counts as one visitor
  anyway.
- **Visits kept before a browser that logged in stayed the team's** are
  marked by the `find-team-visits` job (`jobs.ts`, `backend/jobs/`), which
  marks the team's every visit of a browser that has another of theirs,
  500 at a time: its dry run says how many. A remembered browser's visits
  join up across days by its ID; one the site doesn't remember, within
  its day.

## The server's events: `recordEvents`

What only the server knows, like a sign-up, a booking or a payment, it
records itself:

```ts
import { recordEvents } from "@/backend/visits/record"

await recordEvents(context.var.database, [
    {
        name: "booked-a-call",
        user_id: user.id,
        visitor_id: keptVisitorId(context) ?? undefined,
        properties: { plan: "monthly" }
    }
])
```

An event is a `name`, lowercase words joined by hyphens, and whatever's
known of it: `at`, a `Date`, now when it's left out; `user_id`, whoever
it's about; `visitor_id`, the ID in their `visitor` cookie
(`keptVisitorId` in `cookies.ts`), which joins it to the visits that led
to it; `path`; and `properties`, flat, at most 32, each a string of at
most 1,000 characters, a number, a boolean or null. It's a row in
`analytics_events` with `source` `server` and no visit.

**An event is never worth failing a request over.** `recordEvents` throws
on an event that isn't one, which is a bug, and when the database is
down: where a person is waiting, catch it and log it. The template records
none of its own, since only the team logs in: a feature a business adds,
like booking, records its own (`recordEvents(database, [{ name: "booked",
user_id }])`).

## Where a visitor is

The country comes from the visitor's IP address, in one of DB-IP's free
databases, which the server downloads itself and holds in memory
(`location.ts`): no service is asked as a visitor arrives, and no
address leaves the server. Which database is `LOCATION_DATABASE` on the
app's service (`.railway/railway.ts`):

| `LOCATION_DATABASE`              | A visit gets                | Download | In memory |
| -------------------------------- | --------------------------- | -------- | --------- |
| `dbip-country-lite`, as it ships | Its `country`               | 4 MB     | 9 MB      |
| `dbip-city-lite`                 | `country`, `region`, `city` | 60 MB    | 120 MB    |

- **It's loaded only on Railway.** A dev server, the tests and CI have no
  `LOCATION_DATABASE`, so nothing is downloaded and every visitor's
  country is unknown: `ask-in-eu` then asks everyone. A test hands the API
  its own lookup (`testApi({ locate })`).
- **The server starts the download as it starts answering**: the API's
  first request is Railway's healthcheck, so the database is usually
  loaded before a deployment takes its first visitor. A lookup never
  waits for it: until it's loaded a visit has no country, and `ask-in-eu`
  asks. It's downloaded again each week (DB-IP publishes monthly), and a
  download that fails is tried again an hour later.
- **To place visitors by city too**, change the one value in
  `.railway/railway.ts` to `dbip-city-lite`. The columns are already
  there, and the 120 MB is about a dollar a month on Railway.
- **Credit DB-IP wherever a place shows.** The databases are free under
  CC BY 4.0, as long as a screen that shows where visitors were, like a
  map or a list of countries, links back to DB-IP:
  `LOCATION_CREDIT` in `utilities/visitors.ts` has the words and the link.

## How long it's kept

| Rows                 | Kept, as the template ships                | The setting             | Read by `prune.ts` as   |
| -------------------- | ------------------------------------------ | ----------------------- | ----------------------- |
| Events               | For good                                   | `keep_events_for`       | `KEEP_EVENTS_FOR`       |
| A visit's IP address | 90 days after the visit started, then null | `keep_ip_addresses_for` | `KEEP_IP_ADDRESSES_FOR` |
| Visits               | For good                                   | `keep_visits_for`       | `KEEP_VISITS_FOR`       |

All three are the app's settings, which a copy changes in
`utilities/settings/app.ts`, each a duration or `"forever"`. The visits
and their events are kept for good: they're the record of what people
did on the site, which a copy can show beside what else it keeps of
someone, like their messages, for as long as it keeps that, and a report
over them reads back as far as they go. An event is about 250 bytes with
its indexes, so a site with 5,000 visits a month, of about eight
events each, adds roughly 120 MB a year. Only the addresses go, since an address says roughly where someone
is, and the visit keeps its country.

A copy that keeps less sets a duration. The events go first, since
they're the bulk of it and say the most about one visitor, and a visit,
with what its events came to, stays for the reports that look back
further; deleting a visit deletes a page's events on it too, so those
are never kept longer than their visit. 25 months (`760 * DAY`) is the
longest France's regulator (CNIL) says to keep what a site measures of
its audience, for a business that keeps to it. A runner deletes what's
older, and blanks the addresses, each hour, a batch at a time
(`pruneAnalyticsRunner`, listed in `backend/workflows/index.ts`'s
`RUNNERS`).

Removing a user leaves their visits and events, without them (`user_id`
goes null).

## In this folder

- `routes.ts`: `/api/visits`, a page's batch, and `/api/visits/consent`,
  the banner's answer.
- `limit.ts`: how much of the pages' events one network may send in a
  day.
- `cookies.ts`: the `visitor`, `visitor_consent` and `visitor_team`
  cookies.
- `record.ts`: `recordVisit`, a visitor's page events, each in its visit,
  and `recordEvents`, the server's own.
- `visitors.ts`: whom the site remembers, and the day's hash, with its
  salt in the bucket.
- `summarize.ts`: a visit worked out from its events.
- `robots.ts`: which visits are a robot's, and what a report counts:
  `BY_PEOPLE`, `BY_ROBOTS` and `byPeopleOrOpen`.
- `late.ts`: what only closes a page, and the visit it belongs to when it
  comes late.
- `app.ts`: this app's own events a page sends by itself, which don't
  make a visit a person's, those that only close a page or bring a visitor,
  its columns that hold a visit's ID, and what else it knows that makes a
  visit a real person's.
- `team.ts`: the team's browsers' visits, marked theirs.
- `jobs.ts`: `find-robot-visits`, which marks the robots' visits kept
  before the rule was what it is, `find-team-visits`, the team's browsers' visits kept
  before they stayed theirs, and `repair-late-visits`, the visits a tab
  closed late made.
- `browsers.ts`: a bot, or what a visitor is on, from their `User-Agent`.
- `location.ts`: a visitor's country from their address, and where GDPR
  applies.
- `prune.ts`: how long rows and addresses are kept, and the runner that
  deletes the rest and blanks the addresses.
- `tests/`: each of them, and the routes through the whole API.
