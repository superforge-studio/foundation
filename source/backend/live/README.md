# Live changes

The admin's screens keep up with the app's data as it changes: when
something is saved, every browser with the admin open hears about it at
once and reads what it shows again. Nobody reloads, and no screen polls
every few seconds to keep up.

```text
 a route, a workflow's step         every server process        each browser with the admin open
 announce(database, change) ──► NOTIFY live ──► LISTEN ──► GET /api/live ──► useLive() reads
                                (Postgres)      (listener.ts)  (routes.ts)      its queries again
```

- **`announce.ts`**: `announce(database, { kind, id })` says that
  something of `kind` changed, the one thing whose ID is `id` if it's
  about one, through Postgres's `NOTIFY` on the `live` channel. Every
  server process hears it, whichever one saved the change: a route's write
  in one, a workflow's step in another, the old and new deployments side
  by side while a deploy goes out. It never throws. `LIVE_KINDS` are the
  kinds there are, the template's (`TEMPLATE_LIVE_KINDS`) and then this
  app's own (`APP_LIVE_KINDS`, `app.ts`).
- **`listener.ts`**: `LiveListener`, one connection per process that
  `LISTEN`s, made as the server starts, for the live settings
  (`backend/settings/`), and kept from then on, which hands each change to
  every stream. `appLive()` is the
  server's, on `context.var.live`, and `stopLive()` ends every stream as
  the process stops.
- **`routes.ts`**: `GET /api/live`, the stream a browser keeps open, as
  server-sent events.
- **`app.ts`**: this app's own kinds, none as the template ships.
- The browser's side is `source/frontend/live/`: `useLive()`, mounted in
  the admin, and what each kind reads again.

## What a change says

A change is its kind and an ID, never what changed:

```json
{ "kind": "orders", "id": "6f1c…" }
```

Whoever hears it reads what changed through the routes, with their own
role's checks, so a change can go to every browser on the team and show
nobody anything their role doesn't. The ID is the changed thing's own,
like a row's UUID: never a person's name, email or anything else that
would say more than where to look. `id` is null for a change to the kind as
a whole, like an import that touched many.

## Announcing a change

Call `announce` with the write, once for what it changed:

```typescript
await database.transaction(async (transaction) => {
    await transaction.update(orders).set({ status }).where(eq(orders.id, id))
    await announce(transaction, { kind: "orders", id })
})
```

- **Inside the write's transaction**, Postgres holds the change until
  the transaction commits, so no browser reads before it's there, and
  drops it if the transaction rolls back. After one, or with no
  transaction, it's sent at once.
- **It never throws.** A change nobody hears about is still saved, and
  each browser reads everything again every minute anyway (below). One
  that isn't a change, like an ID over 200 characters, is logged and
  never reaches Postgres, so it can't fail the transaction it's in; a
  `NOTIFY` that Postgres itself refuses inside a transaction, which only
  a full notification queue or a dropped connection makes it do, fails
  that transaction, as any statement would.
- **Inside a transaction, the same change said twice is sent once**:
  Postgres keeps one of each payload a transaction sends. Many changes of
  one kind, like an import's, are better said once as a whole (`id`
  left out).
- **A workflow's step** announces as a route does, with the database the
  step writes with, once its write has landed.

The template announces three kinds: `team`, as someone on the team logs in
(`auth/login.ts`), since Settings' Team shows when each person last did;
`settings`, as a live setting changes, by its key, which every server
process reads its values again on (`backend/settings/`) as well as
Settings' Preferences; and `job-requests`, as a job that needs a person's
approval is asked for, approved or declined, by the request's ID
(`backend/jobs/`), for the page that approves it.

## Adding a kind

1. Add it to `APP_LIVE_KINDS` in `app.ts`, a word for what changed, like
   `"orders"`.
2. Say what it reads again in `APP_LIVE_QUERIES`
   (`source/frontend/live/app.ts`): typecheck fails until every kind has
   a line there.
3. Call `announce` where it's written.

A kind's name is a contract between deployments while a deploy goes out:
a browser on the old build that hears a kind it doesn't know reads
everything again, so a new kind never breaks an old page.

## The stream

`GET /api/live`, for anyone on the team logged in in a browser
(`loggedIn` and `inBrowser`): a token, Claude's or a script's, is refused
403 `browser-only`, since it asks the API when it needs to know.

- It answers `text/event-stream`: a `ready` event as it opens, with
  `retry: 1000`, so a browser whose stream drops opens it again a second
  later; a `change` event with every change heard since the last one
  (`{ "changes": [{ "kind": …, "id": … }] }`), each once, and past 100 at
  once, each kind once as a whole; and a `missed` event when the
  process's listener lost its connection and made it again, so changes may
  have gone by unheard. A comment line every 25 seconds keeps a quiet
  stream open.
- It ends after 5 minutes, and the browser opens another. Who's logged in
  is checked as it opens, so someone logged out, or taken off the team,
  hears at most 5 minutes more of kinds and IDs, and can read nothing
  with them.
- While the server is stopping, it answers 503 `stopping`, and the
  browser opens it again a moment later, on the deployment taking over.

**Through Railway**: its edge streams `text/event-stream` as it's
written, never caching, buffering or compressing it
(<https://docs.railway.com/networking/cdn#streaming-and-websockets>), and
lets a request run 15 minutes while it keeps sending, closing one after 5
minutes of nothing, so the heartbeat and the 5-minute end keep well inside
both. Nothing under `/api` is cached anyway (`Cache-Control: no-store`).
Cloudflare, in front of some domains, drops a connection after 100 seconds
of nothing, which the heartbeat is well inside too. **In a dev server**,
Vite hands the stream on as it's written. CI's smoke test opens one on the
build, as Railway runs it, and checks it streams at once, hears a change,
and ends as the server stops (`workbench/scripts/smoke-test-live.mjs`).

**Stopping**: an open stream keeps the server from closing, so Railway's
SIGTERM ends every stream first (`stopLive()`, in `source/node.ts`, after
the workflows stop and before the server closes), and each browser opens
its stream again on the new deployment.

## Connections

The listener is one connection per process, beside the app's pool and
DBOS's, made only once a browser opens a stream, so a process holds at
most 24, and the two running while a deploy goes out 48
(`source/database/index.ts`). It's named `app live` in
`pg_stat_activity`. A connection that drops is made again, a second later
and then doubling to 30 seconds, and each stream told it missed something;
one that dies without a word is found within a minute, by a query it has
to answer in 10 seconds.

## Tests

`tests/live.test.ts`: a change heard by every subscriber, inside a
transaction only once it commits, one that isn't a change refused without
failing its transaction, the listener listening again after its
connection is cut, the stream as a browser reads it, someone logging in
heard as `team`, the stream ending as the process stops, and nobody
logged out or with a token let in. `testApi()` gives every test a
listener on its own database (`tests/support/listener.ts`), which
connects only once a stream opens.
