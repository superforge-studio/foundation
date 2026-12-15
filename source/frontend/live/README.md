# Live screens

The admin's side of live changes (`source/backend/live/README.md` has the
whole of it, the server's side and the stream): `useLive()` keeps a
stream of the app's changes open while the admin is, and reads again what
each change touched, so a screen shows what's saved without a reload.

- **`index.ts`**: `useLive()`, mounted once, behind login
  (`routes/admin/route.tsx`). It opens the stream (`GET /api/live`) with
  the browser's `EventSource`, and hands what it hears to the refresher.
- **`refresher.ts`**: `LiveRefresher`, when the page reads again, apart
  from the browser so its tests run in Node (`tests/refresher.test.ts`).
- **`queries.ts`**: what each kind reads again, the template's
  (`team`, Settings' Team), and `readsFor`, the query keys for a set of
  changes.
- **`app.ts`**: `APP_LIVE_QUERIES`, what each of this app's own kinds
  reads again, none as the template ships.

## What a kind reads again

Each kind lists the keys of the queries that show it, each the start of a
key, as TanStack Query's `invalidateQueries` takes one, so `["orders"]`
reads every query whose key starts with it:

```typescript
export const APP_LIVE_QUERIES: Record<AppLiveKind, LiveReads> = {
    // Every query of the orders, whichever changed
    orders: [["orders"]],
    // Or by the changed thing's ID: null for the kind as a whole
    invoices: (id) =>
        id === null
            ? [["invoices"]]
            : [
                  ["invoices", id],
                  ["invoices", "list"]
              ]
}
```

Reading a query again refetches it where a screen shows it, and marks it
stale elsewhere, so it's read when a screen next shows it: listing a
query no screen has open costs nothing. Typecheck fails until every kind
in `backend/live/app.ts` has a line here.

## When the page reads again

- **A moment after a change**, 250 ms, so changes that land together, like
  a write and the workflow it starts, are read once.
- **Once the person's own writes in flight have landed** (TanStack
  Query's `isMutating()`), since reading before one lands would take
  what the screen already shows off it for a moment; it waits at most 10
  seconds, so a write that never settles can't hold the page.
- **In a hidden tab, once it's showing.** The stream stays open while the
  tab is hidden, and what it hears waits until the tab is in front again.
  TanStack Query reads its queries itself then, so what's read for the
  stream doesn't start them over.
- **Everything, when the stream opened again or missed something**: it
  ends every 5 minutes and the browser opens another, a dropped connection
  opens again a second later, and the server says `missed` when it lost
  what it listens with. What changed in between wasn't heard.
- **Everything, every minute while the stream is open**, in case it
  missed something, **and every 30 seconds while it isn't**, which is how
  the page keeps up when the stream can't open. When the browser gives up
  on the stream, as after a 503 from a server that's stopping, it's
  opened again after 2 seconds, then doubling to a minute.

A kind the page doesn't know, said by a newer deployment while a deploy
goes out, reads everything, since the page can't tell what it touched.
