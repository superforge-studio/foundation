# Writing code

Read this before writing or editing any code here. `AGENTS.md`
owns the universal layer (architecture index, README rules, the commit
gate); this doc owns everything about producing code: where it goes, the
data and its migrations, local development, the conventions tooling can't
enforce, and the verification loop.

## Where code lives

Everything runs in one Node server on Railway (`source/node.ts`).
`source/server.ts` decides who answers a request:

| Path       | Handled by                       | Rendered                                     |
| ---------- | -------------------------------- | -------------------------------------------- |
| `/api/*`   | Hono (`source/backend/index.ts`) | —                                            |
| Every page | TanStack Start                   | Prerendered at build, served as static files |
| Not a page | TanStack Start                   | On request: the not-found page               |

Before any of them, it asks the app's own answers (`appAnswer`,
`source/app.ts`), for whatever they claim, like a path under `/api` on a
host of the app's own; what they leave goes on as the table says.

A page is only ever fetched: anything but a `GET` or a `HEAD` sent where a
page would be, like a webhook given the site's address, is refused with a
405 before it reaches Start, which would draw the page and answer 200.
Every request nothing answers, and every one that fails, is logged
(`source/backend/misses/`; "Logging and tracing", below).

Static files, the prerendered pages among them, are served **before**
`source/server.ts` runs. A page never reaches it, so don't put
request-time logic (auth, redirects, headers) in front of one and expect it
to run. A page that needs to change per request is client-rendered (`ssr:
false` on its route) and left out of the prerender.

**A prerendered page's first draw in the browser is the one the prerender
made**, for a visitor, or React logs a hydration error and draws it
again. React hydrates the root's part of a page first, and each route's
part in a later pass, so a route's components can hydrate after the
browser has learned more, like who's logged in, which the toolbar asks at
once. `useSession()` answers `loading` on any render that hydrates,
whatever the browser knows by then. Anything else only the browser knows,
like the window's address, is read with `useSyncExternalStore` and a
server snapshot of what the prerender drew, as the consent banner reads
whether to ask, or once `useHydrated()` (`@tanstack/react-router`) says
the page has hydrated.

### Headless

**Every database read and write goes through `backend/`'s operations, and
routes under `/api` are how people and agents reach them.** It's a rule,
not a preference. There are three ways into the data, and if each read and
wrote it its own way, their checks would drift apart:

```text
 Website (pages)          Claude, at /admin/mcp      Workflows (DBOS)
       │ the typed client       │ HTTP, with a token         │
       └───────────────► routes under /api                   │
                               ▼                             ▼
             operations: plain functions, the only code that touches the database
                               ▼
                  Postgres: public · auth · internal · dbos
```

- **Only `backend/` touches the database, and inside it only
  operations do**: plain functions that take the database and their
  input and answer what happened, named for what they do
  (`users/sync.ts`, `auth/sessions.ts`). A route checks what came in,
  calls an operation, and answers; a workflow's step calls one. Neither
  runs a query of its own.
- **The website reaches data only over HTTP**, through the API's typed
  client (`source/backend/client.ts`) with the visitor's session. Pages,
  route loaders and TanStack server functions never touch the database,
  and nothing in `frontend/` imports from `database/`. A page that needs
  data asks the API, through TanStack Query.
- **`database/` is imported only by `backend/`**, and by its own scripts
  and tests.
- **Claude is one of the ways in.** It connects to the app's MCP
  (`backend/mcp/`), logged in as one of the team with a token Infra
  signs, which the login middleware takes in a cookie's place
  (`backend/auth/agents.ts`), and its tools call the routes under `/api`
  in this process. So every route is a tool, with its checks, Claude
  does no more than its person's role lets them, and a route that changes
  who can log in takes `inBrowser`, so no token can.
- **So is a script with an API token.** What can't log in through a
  browser as Claude does, like a scheduled job or another platform's
  agent, calls `/api` with `Authorization: Bearer api_…`, a token one of
  the team made on their account page, acting as them with the scopes
  they gave it (`backend/auth/api-tokens.ts`), until they revoke it. The
  middleware takes it as it takes Claude's, and `inBrowser` refuses it
  the same way.
- **The system is the code.** A workflow, a runner, a job's run or the
  seed calls operations directly, never a route, so it never passes the
  login middleware and needs no permission: it's code in the repository,
  changed only by a commit. There's no token for it, so none can leak.
  Everyone who reaches the data from outside, a person, Claude or a
  script, does it through a route, as someone on the team, with what
  their role allows ([The team and what each role may
do](#the-team-and-what-each-role-may-do)).
- **A feature is a route before it's a screen.** Anything a person or an
  agent can do is a route, with its checks, so a script or an agent can do
  through the same route what a person does on the site. A workflow, which
  runs inside the server, calls the operation behind it directly, not the
  route over HTTP.
- **Two tests hold it, so whatever a screen shows, Claude can read too.**
  `source/frontend/tests/headless.test.ts` reads every file a page may
  run, `frontend/`'s and `utilities/`', tests aside. It fails one that
  imports anything from `database/`, even a type. It also fails one that
  imports a value from `backend/` other than `client.ts`, or from the
  server's own files at the top of `source/` (`server.ts`, `app.ts`). And
  it fails one that uses a TanStack server function (`createServerFn`,
  `createServerOnlyFn`, `useServerFn`, their `createMiddleware`, or
  `@tanstack/react-start/server`). The failure names the file, the line
  and the import, and what to do instead: an operation, a route that calls
  it, and the typed client. A value both sides need goes in `utilities/`.
  With `verbatimModuleSyntax`, only `import type` ships nothing:
  `import { type X }` still loads its module, so it counts as a value.
  Then `source/backend/tests/routes.test.ts` fails a route that doesn't
  say who may call it
  ([what each role may do](#the-team-and-what-each-role-may-do)). So the
  moment a route says, the MCP's `list_routes` lists it to whoever's role
  reaches it, unless it takes `inBrowser`, the one way to keep a route of
  the team's out of the MCP (`backend/mcp/`).

One layer of operations means one place for the checks, the authorization
and the tests, whichever way in.

### Choosing where new code goes

`source/` has four areas, and the line between the first two is the one that
matters:

- **`frontend/`** — the website: file-based routes, components, queries,
  the router and styles. TanStack Start renders it on the server too (the
  prerender), so "frontend" means _the site_, not "runs only in the
  browser".
- **`backend/`** — the Hono API under `/api`, a folder per feature, the
  workflows, and the typed client the frontend calls the API with
  (`client.ts`). **`frontend/` imports nothing from `backend/` except
  `client.ts` and types** (`import type`). `client.ts` only takes the API's
  types, so no server code reaches the browser bundle; importing anything
  else from `backend/` would ship it, and `frontend/tests/headless.test.ts`
  fails it ([Headless](#headless)).

  ```text
  backend/
    index.ts        apiWith(): mounts each feature's routes, and puts the
                    database, the bucket and the workflows on context.var
    app.ts          this app's own: its features' routes, and what they
                    see on context.var ("Yours and the template's")
    client.ts       the typed client the website calls the API with
    context.ts      what every route sees on its context
    failures.ts     the one failure shape: failure(), validated()
    described.ts    described(): what a route does, for Claude's list_routes
    workflows/      DBOS, for background work (its README has the rules)
    infra/          Superforge Infra, the one wrapper for calling it
    auth/           logging in through Infra, the sessions, loggedIn and
                    permitted, and the team and its roles (app.ts)
    <feature>/      one folder per feature, like health/, account/ and
                    users/
      routes.ts     Hono: check the input, call an operation, answer
      <verb>.ts     its operations, a file per verb, like create.ts and find.ts
      workflows.ts  its workflows, if it has background work
      tests/
  ```
- **`database/`** — the Postgres database: its Drizzle schema, `connect()`
  and `appDatabase()`, the migrations ([Data](#data)) and this checkout's
  own Postgres ([Local development](#local-development)). Server-only: used
  by `backend/`, never by `frontend/`.
- **`utilities/`** — what both sides share. Nothing here may import from
  the other three. It has five folders, and a file that fits none of them
  sits at the top, named for what it's about, like `webhooks.ts`:
  - **`primitives/`**, what knows nothing of the app, and could be copied
    into another one unchanged: `durations.ts`'s `MINUTE` and `WEEK`. Nothing here imports even from the rest of `utilities/`.
  - **`schemas/`**, the zod schemas both sides check with, a file per
    feature, so a form and the route it posts to check with the same one:
    `failures.ts`, the shape every failure takes. A schema only one side
    uses stays on that side.
  - **`permissions/`**, what someone on the team may do: the areas of the
    app, the template's in `index.ts` and this app's own in `app.ts`, the
    roles' levels in each, and `allows()`, the check both sides make
    ("The team and what each role may do").
  - **`settings/`**, what a business decides about its app, which the code
    reads from `SETTINGS`: the template's defaults in `index.ts`, with this
    app's own over them in `app.ts`.
    Its `live/` lists the live settings, which the app reads while it
    runs and the owner or Claude changes at once, with no deploy: a model's
    name, a voice agent's configuration, and the template's own, the most a
    job may cost before a person approves it, which only a person changes. Never a secret, which stays a
    Railway variable (`source/backend/settings/README.md`).
  - **`logs/`**, how the server writes its logs, and the secrets it keeps
    out of them, this app's own in `app.ts`
    ([Logging and tracing](#logging-and-tracing)). The server's alone, and
    Node runs it from source for `source/tracing.ts`, so it imports only
    packages and its own files, by their whole names (`./secrets.ts`).

`source/server.ts` and `source/node.ts` sit above them all. TanStack's
`router.tsx` and generated `routeTree.gen.ts` live in `frontend/`
(configured in `vite.config.ts`).

### Yours and the template's

**A file has one owner: the template, or this app.** An update from the
template (`workbench/updating.md`) changes the template's files, so
anything of the business's written into one meets the next update as a
conflict. Most of what an app adds is a file of its own already: a
feature's folder in `backend/`, a page's route, a component, a query. The
exception is a list the template keeps that an app adds to, like the
tables or the routes, and what a business decides, like who's on its team
or what its Railway project is called. Each of those has a file of the
app's beside the template's, named `app.ts` (`app-events.ts` for the
events and queues, `app-titles.ts` for the areas' names), which the
template's reads. The template made each
once, and no update changes it:

| The app's own                                                                                                   | go in                                                 | beside the template's                        |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------- |
| Tables                                                                                                          | `source/database/schema/app.ts`                       | `schema/foundation.ts`                       |
| Seeders, and tables that get none                                                                               | `source/database/seed/app.ts`                         | `seed/seed.ts`                               |
| Kinds of file in the bucket                                                                                     | `source/database/storage/app.ts`                      | `storage/files.ts`                           |
| Routes, and what they see on `context`                                                                          | `source/backend/app.ts`                               | `index.ts`, `context.ts`                     |
| Workflows and runners                                                                                           | `source/backend/workflows/app.ts`                     | `workflows/index.ts`                         |
| Jobs                                                                                                            | `source/backend/jobs/app.ts`                          | `jobs/index.ts`                              |
| The team, what each role may do, and whoever else logs in                                                       | `source/backend/auth/app.ts`                          | `auth/access.ts`, `auth/others.ts`           |
| Checks before the app says it's healthy                                                                         | `source/backend/health/app.ts`                        | `health/routes.ts`                           |
| Areas of the app, and roles of its own                                                                          | `source/utilities/permissions/app.ts`                 | `permissions/index.ts`                       |
| What the dashboard calls an area whose key isn't its page's name                                                | `source/utilities/permissions/app-titles.ts`          | `permissions/index.ts`                       |
| Settings: the site's title, whom it remembers, its privacy policy, how long things are kept, Your files' limits | `source/utilities/settings/app.ts`                    | `settings/index.ts`                          |
| Live settings, which the app reads while it runs, like a model's name                                           | `source/utilities/settings/live/app.ts`               | `settings/live/index.ts`                     |
| Events, and queues                                                                                              | `source/backend/workflows/app-events.ts`              | `events.ts`, `queues.ts`                     |
| Services that post it webhooks                                                                                  | `source/backend/webhooks/app.ts`                      | `webhooks/sources.ts`                        |
| Kinds of live change                                                                                            | `source/backend/live/app.ts`                          | `live/announce.ts`                           |
| Kinds of record the search finds                                                                                | `source/backend/search/app.ts`                        | `search/kinds.ts`                            |
| Events of the site's own that a page sends by itself, which don't make a visit a person's                       | `source/backend/visits/app.ts`                        | `visits/robots.ts`                           |
| Its Railway project's names, region, domains and variables                                                      | `.railway/app.ts`                                     | `.railway/railway.ts`                        |
| The admin's sections, and Settings' parts                                                                       | `source/frontend/components/dashboard/app.ts`         | `navigation.ts`, `settings/screen.tsx`       |
| What the admin's Overview shows (`app.ts` there)                                                                | `source/frontend/components/dashboard/overview/`      | `overview/parts.tsx`                         |
| What the admin's palette lists, what it searches on the server, and its kinds' icons                            | `source/frontend/components/dashboard/palette/app.ts` | `palette/template.ts`, `palette/results.tsx` |
| What each kind of live change reads again                                                                       | `source/frontend/live/app.ts`                         | `live/queries.ts`                            |
| Answers of its own, asked before the rest                                                                       | `source/app.ts`                                       | `source/server.ts`                           |
| Secrets its logs never hold, by name or by shape                                                                | `source/utilities/logs/app.ts`                        | `logs/names.ts`, `logs/secrets.ts`           |
| Stand-ins a test gets for the app's own                                                                         | `source/backend/tests/support/app.ts`                 | `tests/support/api.ts`                       |
| The upgrade test's samples of its columns                                                                       | `source/database/tests/support/app.ts`                | `tests/support/fill.ts`                      |

**Never add the app's own to a file the template owns.** When the
template has no place for what the app needs, change the template's file
and say so in the PR, so the conflict the next update brings there is
expected. What the business is meant to make its own stays its own through
an update: the pages and their look, `PRODUCT.md` and `DESIGN.md`.

- **A new page** → a route file under `source/frontend/routes/`. Link to
  it from somewhere reachable from `/`: the prerenderer crawls links, and an
  unlinked page is not prerendered. A page that throws during the crawl
  fails `pnpm build`.
- **A new feature** → a folder in `source/backend/` named for it
  (`contacts/`), with its routes in `routes.ts`, a Hono app of its own
  mounted in `app.ts` (`appRoutes`), and its operations beside them, a
  file per verb
  (`create.ts`, `find.ts`). `health/` is the smallest example. Never a
  TanStack server function ([Headless](#headless)): Hono routes are plain
  HTTP, so a webhook, a script or an agent can reach them too.
- **A new API endpoint** → a route in its feature's `routes.ts`, which
  says what it does with `described("…")` first among its handlers
  (`backend/described.ts`), checks what comes in with
  `validated(target, schema)` (`backend/failures.ts`), calls an
  operation, and answers. Claude reads both through the MCP's
  `list_routes` (`backend/mcp/README.md`, "The tools"): the description,
  a sentence or two on what it answers or changes and anything its
  input's shape doesn't say, and the JSON body and query the validators
  check, shown as a line of TypeScript-like types, so an agent never
  guesses what a route takes. It reads the
  database from `context.var.database`, never `appDatabase()` directly, so
  a test can hand it its own, and likewise `context.var.storage` and
  `context.var.workflows`. The browser calls it through the typed client
  in `source/backend/client.ts`, inside a TanStack Query `queryOptions` or
  `mutationOptions` in `source/frontend/queries/`, a file per area of the
  API, like `users.ts`.
- **An operation** → a plain function in its feature's folder that takes
  the database (a `Database`, so it runs inside a transaction too) and its
  input, and answers an `OperationResult` when it can fail in a way its
  caller handles ([Tagged results](#tagged-results-for-expected-failures)). It's the only code that queries the database, so the
  checks a write needs beyond its input's shape (that the row exists, that
  the user may) live here, where every way in gets them.
- **A call to an outside service** (an email provider, a payments API) →
  one wrapper for that service, in a folder of its own under `backend/`
  named for it, which every route and step calls; never a bare `fetch` in
  a route. The wrapper owns its credential, its timeouts, its retries and
  its pacing, parses what the service sends with zod, logs each call's
  outcome, and answers an `OperationResult` for the failures its callers
  handle. It goes on `context` for every route (`AppVariables` and
  `appVariables`, `backend/app.ts`), and a test hands its callers a fake of
  it (`backend/tests/support/app.ts`). Superforge Infra's is
  `backend/infra/`, on `context.var.infra`, with a stand-in the tests and
  a dev server without a key use.
- **A table or a column** → the app's own tables are in
  `source/database/schema/app.ts`, and the template's in
  `schema/foundation.ts`, both exported from `source/database/schema.ts`,
  which the code imports them from; with a migration from
  `pnpm database:generate` ([Migrations](#migrations)).
- **A new React component** → a folder of `source/frontend/components/`
  by what it's for: `primitives/` for shadcn's (`pnpm dlx shadcn@4 add
  <name>`, which `components.json` sends there), `states/` for what a
  screen shows while it's empty, loading or lost (`not-found.tsx`, and
  `load-error.tsx` for a page that couldn't load),
  `site/` for the public pages' and `dashboard/` for the admin's screens.
- **A screen behind login** → a route under
  `source/frontend/routes/admin/`, drawn in the browser (`ssr: false` on
  `admin/route.tsx`) and left out of the prerender (the `filter` in
  `vite.config.ts`), since it changes per visitor, which knows who's
  logged in, and what their role lets them do, from `useSession()`
  (`frontend/queries/auth.ts`). It sits in the admin's frame
  (`components/dashboard/shell.tsx`), most often as a list beside the one
  chosen from it, chosen by an id in the address (`?order=`), so Back and
  a shared link keep it, and gets a place in the sidebar, a line in
  `APP_NAVIGATION` (`components/dashboard/app.ts`), with the area it
  shows, so someone whose role can't read that area doesn't see it, and
  draws `NotPermitted` for them if they open it anyway
  (`components/dashboard/README.md` has the steps). An address under
  `/admin` that's no page is answered in the same frame (`AdminNotFound`),
  and anywhere else by the site's own (`components/states/not-found.tsx`).
  Public pages stay prerendered, like `/login` itself.
- **A route that needs the user** → `permitted("<area>")` before its
  handler (`backend/auth/logged-in.ts`) for what's the business's, the
  area it's in, which answers 401 `logged-out` without a live session, 403
  `not-permitted` to someone whose role doesn't reach it, saying the area
  and level it needed, and puts the user on `context.var.user` and what
  they may do on `context.var.permissions`; `loggedIn` for what's anyone
  on the team's own, like their account; `maybeLoggedIn` for a route a
  visitor may call too, with the user or null. Nothing else reads the
  session's cookie or `auth.sessions`, so who's logged in, and who may do
  what, is decided in one place, whatever a page shows. A test fails any
  route under `/api` that says none of these and isn't one of the few
  anyone may call (`backend/tests/routes.test.ts`, `ANYONE`, and the
  app's own in `tests/support/app.ts`, `APP_ANYONE`).
- **Someone besides the team who logs in**, like a customer with a page
  of their own → a second kind of person, given a way in through
  `OTHERS` (`backend/auth/app.ts`, on `auth/others.ts`, which says what
  it's asked), from a feature of its own that keeps them, with a table of
  its own for their sessions and a check of its own for their routes.
  The team's login, `auth.sessions`, `loggedIn` and `permitted` stay the
  team's alone.
- **A route anyone may call that writes**, like a form's or a booking's
  → `countAttempt` before anything else (`backend/rate-limits/count.ts`),
  by what it limits and `networkKey(ip)`, a hash of the caller's network,
  and 429 `too-many` with a `Retry-After` once it's past the most it
  allows, so a script can't fill the database with junk. It's counted in
  `internal.rate_limits`, so every server and every deploy count together.
  An attempt that's more than one thing, like a batch of a page's events,
  counts as its `amount` (`backend/visits/limit.ts`).
- **A file the team uploads, or one the app hands someone** → Your files,
  under `/api/files` (`backend/files/`), whose rows name it and whose
  bytes are in the bucket's `files` folder; a file the code itself writes
  and reads, like an invoice it makes, is a kind of its own instead (the
  bucket, under [Data](#data)).
- **Something that runs in the background** → a workflow, in its
  feature's `workflows.ts`, listed in `backend/workflows/app.ts`, and
  queued in the transaction of the write it's for, by name with
  `queueWorkflow` or on an event with `queueEvent`
  (`backend/workflows/queue.ts`), or started from a route through
  `context.var.workflows` (`source/backend/workflows/README.md` has the
  rules every step follows, and "Queueing a run with a write" what goes in
  the transaction and what goes in a workflow). Work at set times, like a
  nightly digest, is a workflow with a cron `schedule`, which DBOS fires.
  Something short that's just due at a time is a timestamp in Postgres
  that a runner checks, not a workflow. A second service in the Railway
  project (`.railway/railway.ts`, the one change a copy makes there),
  started from this same package with its
  own start command, or a cron service with a `cronSchedule`, only when
  something must deploy or scale on its own. Not a second package: one
  database means one package.
- **Telling someone on the team something**, on their phone's lock screen
  or their computer's corner, even with the app closed → `notify` from a
  step of the workflow it's part of, with their user IDs, once the write
  it's about has landed (`source/backend/push/README.md`, "Sending one").
  It never throws, so the step never tries again over it. Each person turns
  notifications on in each browser they want them in, from their account
  page (`source/frontend/notifications/README.md`).
- **A screen that should change as the data does**, while someone has
  it open → `announce(database, { kind, id })` with the write
  (`backend/live/announce.ts`), the kind in `APP_LIVE_KINDS`
  (`backend/live/app.ts`), and what it reads again in `APP_LIVE_QUERIES`
  (`frontend/live/app.ts`): every browser with the admin open reads the
  queries that show it again at once (`source/backend/live/README.md`,
  "Adding a kind"). Never a `refetchInterval` of a screen's own to keep
  up.
- **A webhook from another service** → a source, in a file of its own in
  `backend/webhooks/`, listed in `APP_SOURCES` (`backend/webhooks/app.ts`),
  posting to
  `/api/webhooks/<source>`, whose deliveries are kept as they came,
  checked, and turned into events for the workflows on them
  (`source/backend/webhooks/README.md`, "Adding a source"). Never a route
  of its own.
- **Content** lives where it's published: a page's copy in its route, and
  copy more than one page shares in `source/utilities/`.

### The team and what each role may do

**Only the team logs in, and the team is listed in code**: `team`
in `ACCESS`, `source/backend/auth/app.ts`, the app's own, each with a slug
that never changes, a first name, a last name, the address they log in
with and their role, an `owner` or a `member` (`TEAM_ROLES`), a member
when it's left out, and their cell in E.164 (`phone`, like
`+15125550143`) if they want the app to ring or text them: a feature that
calls or texts the team reads it there, never a number of its own. `auth/access.ts`, the template's, has what a team
member is and the checks on the list. As the template ships, they're the only users there are, and nobody else logs in: an
address the list doesn't have is refused before Infra is asked to email
it. It's code, not a Railway variable or a screen, so a dev server logs in
the way production does, and the team only changes with a commit.

- **The database follows the list.** The server's start, and each login,
  make each listed person's row follow how they're listed
  (`backend/users/sync.ts`), found by their slug, so a new address
  changes their row rather than making another, and deactivate anyone
  taken off it (`deactivated_at`), ending their sessions and API tokens
  while their row, and what they did, stays. Listing them again with the
  same slug brings the same row back. A new address ends every way in the
  old one had, sessions, API tokens and Claude's connections, since the
  code can't tell someone's own new address from someone new in their
  place: someone new gets a slug of their own. The login middleware
  counts someone only while the list has them, by their slug with their
  row's address, whatever the database says, so taking them off, or
  giving their slug another address, logs them out at their next
  request.
- **What each role may do is a level in each area of the app**:
  `roles` in the same `ACCESS`, and the areas in
  `source/utilities/permissions/` (`AREAS`: the template's in `index.ts`,
  the app's own in `app.ts`), which both sides read. A level is `none`, `read` or `write`, each including
  the one before. A role is given `"everything"`, every area there is and
  every one added later, as the `owner` is, or a level for each area it
  may use, the rest being `none`, as the `member` is. An area is what a
  person would grant, roughly a screen of the admin, never a table: one
  action writes many tables, and a renamed table mustn't change who may
  do what.
- **Every route of the business's names its area**, with
  `permitted("<area>")`: a `GET` needs `read`, and anything else `write`,
  unless the route says (`permitted("orders", "read")` for a `POST` that
  only reads). One that's someone's own, like their account, takes
  `loggedIn`. That's the only check: not Postgres's row-level security,
  since every read and write already goes through `backend/`'s
  operations behind a route ([Headless](#headless)), and one app holds
  one business, so there's no tenant to wall off. A rule about which
  rows, like a technician who sees only their own appointments, goes in
  the operation, which takes the person and filters by them.
- **A token never does more than its person.** Claude's token and an API
  token act as the person who made them, with what their role allows,
  narrowed by what they gave the token: `read` reads every area their
  role reads, and `act` changes what their role may change. A token can't
  be given more than its person has, and what only a browser may do
  (`inBrowser`) no token does.
- **The admin follows the same levels.** `/api/auth/session` answers the
  person and their `permissions`, which `useSession()` hands every screen,
  and `allows(permissions, area, level)` (`utilities/permissions/`) is
  the check on both sides: the sidebar leaves out a section someone can't
  read, and a button that writes, like Settings' Add someone, shows only
  to a role that may write. Hiding it is a courtesy; the route is the
  guard.
- **A new area**, like `orders`, goes in `APP_AREAS`
  (`utilities/permissions/app.ts`), with what it covers, its routes name
  it, and each role in `roles` is given it: the `owner` has it already,
  and a `member` doesn't until it's given a level there. Its screen's
  section names it in `APP_NAVIGATION` (`components/dashboard/app.ts`).
  Settings calls it by its key, in words ("Orders"), unless
  `APP_AREA_TITLES` (`utilities/permissions/app-titles.ts`) says what
  people call it.
- **A new role**, like `technician`, goes in `APP_ROLES`
  (`utilities/permissions/app.ts`), with its name on screen, and its areas
  in `roles` (`auth/app.ts`); then someone is listed with it
  (`role: "technician"`). Nothing in the database changes.
- **An area a release of the template adds** is the owner's alone in a
  copy until its `roles` give it, since the copy's `roles` are its own: the
  release's notes say which role the template would give it.
- **In a test**, routes read the team from `context.var.access`, and a
  test hands its own (`testApi({ access })`), with its own `roles` when it
  tests one, or logs someone in with `logInAs(api, email, role)`, which
  lists them first, an `owner` unless it says. A test's own `roles` start
  from this app's and change only the one it tests
  (`{ ...ACCESS.roles, member: { files: "read" } }`), never spell out
  `owner` and `member` alone, so it still passes in a copy that lists its
  own roles too.

### How a route fails

**Every route fails in one shape**, so the site, scripts and agents read a
failure the same way, whatever route it came from
(`source/utilities/schemas/failures.ts`):

```json
{ "error": { "reason": "not-found", "message": "No such file" } }
```

`reason` is for a program to branch on, a kebab-case word or two that
never changes once a route answers with it, and `message` is for a person.
The status says what kind of failure it is: 400 for input that doesn't
fit, 401 for nobody logged in, 403 for someone who may not, 404 for what
isn't there, 409 for a conflict, 503 for a dependency that's down.

- **An expected failure** is answered with
  `failure(context, status, reason, message)` (`backend/failures.ts`),
  usually from the result an operation answered:
  `failure(context, 404, found.error, "No such file")`. The typed client
  knows each reason a route can answer.
- **Input that doesn't fit** is answered by `validated()` itself: 400,
  `invalid`, and `issues`, what didn't fit, field by field. A body that
  isn't JSON at all is 400 `invalid` too, without `issues`.
- **Another origin's request** that would change something (any method
  but `GET`, `HEAD` and `OPTIONS`) is 403 `forbidden` (`refuseOtherSites`
  in `index.ts`) when the browser says where it came from: an `Origin`
  that isn't this host, or a `Sec-Fetch-Site` of `cross-site` or
  `same-site`, like a sibling subdomain's page, whatever its body. A
  script or curl sends neither, so it gets through.
- **A body over a megabyte** is 413 `too-large` (`API_BODY_LIMIT` in
  `index.ts`), before it's read; a route that takes more sets its own
  limit after its checks, as a dev server's upload does.
- **A path no route answers** is 404 `not-found`, and **a route that
  throws** is 500 `unexpected`, logged (`index.ts` mounts both handlers).
  Throwing is for bugs, never for a failure a caller handles.
- **A page reads a failure** with `readFailure(response)`
  (`frontend/queries/failures.ts`), inside its query, as `users.ts` does,
  which answers `unavailable` for an answer not in this shape, like
  Railway's own page while the server is down.

## Data

There's **one database, Postgres**, on Railway, queried with Drizzle
(`drizzle-orm/node-postgres`) from `source/database/`.

|                       | Postgres                                                                       |
| --------------------- | ------------------------------------------------------------------------------ |
| Holds                 | the users, the team, in `public`, and their sessions and API tokens, in `auth` |
| And                   | Your files, `files` and `file_folders`, and the site's analytics, in `public`  |
| And                   | the webhooks' deliveries and the rate limits, in `internal`                    |
| And                   | DBOS's, the workflows' runs and steps, in `dbos` (`backend/workflows/`)        |
| Schema                | `source/database/schema.ts`, from `schema/foundation.ts` and `schema/app.ts`   |
| New migration         | `pnpm database:generate`, into `source/database/migrations/`                   |
| Applied in production | `pnpm database:migrate`, Railway's pre-deploy command, before each deploy      |
| `pnpm dev` uses       | the checkout's own (`source/database/local/`), with the branch's migrations    |
| The tests use         | a database of each test's own, on the checkout's Postgres, in CI too           |
| Checked in CI by      | `pnpm database:check`, the tests from empty, and the PR's upgrade test         |
| Read by hand with     | `pnpm database:sql "<query>"`, or the database's Data tab on Railway           |
| Restored with         | point-in-time recovery, to any moment in about the last four weeks (below)     |

The conventions every table follows are in `schema.ts`'s header: named for
the thing itself (`files`), or for what it's about and then what its rows
are (`file_folders`), never repeating its Postgres schema (`auth.sessions`),
snake_case columns, uuids for our own rows, every timestamp a
`timestamptz` to the millisecond (`columns.ts`), compared against `now` and
`fromNow` from `time.ts`.

**A table's name starts with what it's about.** One that is the thing
itself is its plural (`users`, `files`); every other table is that thing's
name, then what its rows are, so a feature's tables sort together:
`file_folders`, and a business's own `vehicle_jobs` beside its `vehicles`.
The Postgres schema already says who sees it, so the name never repeats it
(`auth.sessions`).

**Every row of ours is keyed by a uuid that Postgres makes** (`id()` in
`columns.ts`, `gen_random_uuid()`), and a column that points at one is a
`uuid()`. An ID that comes in is checked with `z.uuid()`. A row people
need to read, say aloud or put on paper gets a field of its own for it,
like an invoice's number, rather than a shorter key.

**A column whose values are a fixed list is `text({ enum: LIST })` with a
check made from the same list, never a Postgres enum (`pgEnum`).** Drizzle
types the two the same in TypeScript, so a Postgres enum buys no type
safety, and the check is what Postgres enforces. A value added to a
Postgres enum can't be used in the transaction that adds it, and a deploy
applies every pending migration in one, so a migration that adds a value
and uses it fails the deploy; a value can't be taken out of one without
rebuilding the type and every column on it; and the upgrade test's sample
rows know a `text({ enum })`'s list, not a Postgres enum's.
`files.state` is the pattern: the list is a constant both sides import
(`FILE_STATES`, `utilities/schemas/files.ts`), and `pnpm database:generate`
writes the migration that changes the check when it changes.

- **A route hands its operations `context.var.database`**, and a
  workflow's step its `context.database`. `source/backend/index.ts` puts it
  there for every request: `appDatabase()`, the server's one pool,
  connected to `DATABASE_URL` (Railway sets it), or to the checkout's own
  database in a dev server, whatever `DATABASE_URL` says. A script makes its
  own with `connect(url)` and ends it with `.$client.end()`.
- **Statements that must land together go in one transaction**:
  `database.transaction(async (transaction) => …)`. Inside it, every query
  goes through `transaction`: one on `database` runs on another
  connection, outside it. A function that may run inside one takes the
  `Database` type, which a `transaction` is too. The work a write means
  goes in it too, queued (`queueWorkflow`, `queueEvent`), so a write never
  lands without its run, and no run starts for one that rolled back.
- **Index the column a foreign key or a join follows.** Postgres doesn't
  index a foreign key's column by itself, and a cascade from a parent then
  scans the child's table.
- **The server keeps 10 connections** (`connect()`'s pool), of the 500
  Railway's Postgres allows, and its workflows up to 13 more
  (`backend/workflows/engine.ts`). A query that holds one for long, or a
  loop that opens many, starves every request behind it.
- **Files go in the Storage bucket, not the database**, one kind of file
  to a folder, and only through that kind. Each kind is a getter on the
  `Storage` class, the template's in `source/database/storage/files.ts`,
  whose header has the first one's shape, and the app's own in
  `storage/app.ts`, named for its folder, which says what a file is
  filed under (a zod schema of its key, like `{ customer_id, invoice_id
  }`), where a key's file goes (`<customer id>/<invoice id>.pdf`), and
  what's in it: `json(schema)`, checked with zod as it's kept and as it's
  read back, `text(content_type)` or `bytes(content_type)`
  (`storage/kind.ts`), and how it shows on a screen of the bucket's
  folders (`shown`: its name, what it holds, and `locked`, with why, for
  files the code writes and depends on). Every kind is listed in
  `Storage.kinds`, which its test checks. An operation then calls
  `storage.invoices.put(key, body)`, with the `context.var.storage` its
  route or step handed it, `.get(key)` (null when
  there's no file) or `.delete(key)`, and never writes a path: a key that doesn't fit its kind, or a path with an
  empty, `.` or `..` part, throws before anything is kept. A file a
  browser fetches or sends goes straight between it and the bucket:
  `.presignGet(key, { seconds, download })` is a link that reads it, and
  `.presignPost(key, { seconds, max_bytes })` a form the browser posts it
  to. A dev server's folder can't sign either (`not-presignable`), so
  there the route serves it with `.open(key, range)`, a stream, or takes
  it and calls `.put`. `.head(key)` describes a file, `.list()` pages
  through the kind's folder, and `.at(path)` reads one by the path a
  listing gave, never changing it. The key's first
  part is what the file hangs off, so all of one customer's files are one
  prefix, and a row in Postgres keeps the key's parts. A kind's JSON schema
  only grows the way a column does, with optional fields, or the files
  kept before fail to read. Underneath, `appStorage()` keeps the bytes in
  Railway's `Storage` bucket through its S3 API in a build, with the
  `STORAGE_*` variables, and in `.storage/` in the checkout in a dev
  server. A test hands `new Storage(memoryStore().store)`
  (`source/database/tests/support/storage.ts`) to the route's `context` in its place.
- **A table goes in one of four Postgres schemas**, by who owns its rows
  and who sees them, and there's never another of ours, nor one per
  feature (features are folders in code). A fifth, `drizzle`, is Drizzle's
  own, its journal of the migrations applied, which `migrate.ts` reads and
  nothing of ours writes:
  - **`public`**, the business's own data, whatever the app is built to
    do: `pgTable(...)`. The users are here: they're the business's team,
    whom its other tables point at (`references(() => users.id)`).
  - **`auth`**, what lets someone in: the sessions and the API tokens:
    `auth.table(...)`. They're the most sensitive rows, since one is as
    good as a password, kept apart so a read-only role can be given
    everything but them. The login codes aren't here: Infra keeps them.
  - **`internal`**, the rest of the machinery, what no person sees, like
    an error log or rate limits: `internal.table(...)`.
  - **`dbos`**, DBOS's own tables, the workflows' runs and queues. DBOS
    makes and migrates it, nothing of ours writes to it, and Drizzle Kit
    leaves it alone (`schemaFilter` in `drizzle.config.ts`).

  `auth` and `internal` are declared in `schema/namespaces.ts` and made by the first
  migration. The upgrade test's sample rows fill all three of ours
  (`SCHEMAS` in `tests/support/fill.ts`).

### Migrations

**The schema is code.** `schema.ts` is the source of truth, and every
change ships as a migration:

1. Edit the schema: the app's own tables are in `schema/app.ts`.
2. Run `pnpm database:generate --name=<what-it-does>` (with `--custom` for
   an empty one to write by hand). drizzle-kit diffs the schema into a new
   SQL file under `source/database/migrations/`, and its snapshot under
   `meta/`, which `pnpm format` then formats. **Read the SQL** — it is
   exactly what will run against production, and it decides whether the
   PR waits for the human's go: one that only adds merges once `check`
   passes, and one that drops, renames, retypes or rewrites what's there
   waits (`workbench/commit-and-deploy.md`, "Pull requests").
3. `pnpm dev` applies it to the checkout's database as it starts, and the
   tests apply every migration from empty. `pnpm database:check`, part of
   `pnpm check`, checks the journal's order and lints every migration with
   squawk (below). On the PR, CI's `tests` jobs apply it over `main`'s
   migrations, on a database with sample rows in every table: the upgrade
   test, which GitHub runs and your own computer doesn't
   (`workbench/commit-and-deploy.md`, "What runs on your own computer").
4. Commit the schema change and the migration together.
5. On merge, Railway runs `pnpm database:migrate`
   (`source/database/migrate.ts`) before the new version starts: every
   pending migration, in one transaction, recorded in
   `drizzle.__drizzle_migrations`. One that fails rolls back with all the
   others, and the deploy stops with the current version still serving.

Never hand-edit a migration that has already shipped (the upgrade test
fails one whose hash changed), never change production's schema by hand,
and never use `drizzle-kit push` (it changes the database with no
migration file to review or replay).

**A migration runs while the previous version still serves**, since it
runs before the new one starts. So:

- **It must be safe for the old code.** Adding a table, a nullable column,
  or a column with a default is safe. Renaming or dropping something the
  running code reads is not: do it in two deploys, first code that stops
  using it, then the migration that removes it.
- **A column in `schema.ts` is one the code uses**, whether or not anything
  reads it: Drizzle names every column its table has in the SQL it writes.
  An insert lists them all, with `default` for each one it isn't given,
  and `select()` and `.returning()` list them all too:

  ```sql
  insert into "users" ("id", "slug", "email", "name", "deactivated_at", "logged_in_at", "created_at")
  values (default, $1, $2, $3, default, default, default)
  ```

  So the deploy that stops using a column takes it out of `schema.ts`,
  and deletes the `DROP COLUMN` that `pnpm database:generate` then writes
  from its migration, leaving the column where it is: the version still
  serving names it, until the new one starts. A column that's `NOT NULL`
  without a default gets `DROP NOT NULL` in its place, since the new code's
  inserts leave it out. The next deploy drops it by hand, since the schema
  no longer has it for drizzle-kit to see go: in a migration of its own
  (`pnpm database:generate --custom`), or, when that deploy changes the
  schema too, in the one it generates, since `--custom` copies the
  snapshot before rather than writing the schema's. A table renamed is the
  same: its old
  name has to answer the old version, as a view under it
  (`CREATE VIEW "old" AS SELECT * FROM "new"`, which Postgres lets the old
  version write through), until the next deploy drops the view.
- **It must not hold a lock the app waits on.** The migration's connection
  sets `lock_timeout` to 10 seconds and `statement_timeout` to 240
  (`MIGRATION_SETTINGS`), under Railway's 300-second pre-deploy timeout, so
  one stuck behind a busy table, or one that runs too long, fails and rolls
  back rather than stalling the app or being killed part way. Building an
  index on a table that has rows blocks its writes until it's done, and
  `CREATE INDEX CONCURRENTLY` can't run inside the migration's transaction,
  so an index on a big table is built outside a migration, with a migration
  that only records it.
- **Existing rows must fit it.** A new `NOT NULL` column needs a default,
  and a new unique index fails on duplicates already there. The upgrade
  test (`source/database/tests/upgrade.test.ts`) fills every table with
  rows shaped to trip exactly that (`tests/support/fill.ts`: a null in each
  nullable column, the same value in each column outside a key), then
  applies the PR's migrations over them.
- **Every lock it takes is held until it commits.** A deploy applies every
  pending migration in one transaction, so a table any statement locks
  stays locked until the last one is done.
- **Data that moves is moved in pages**, by a job, not by a migration over
  a big table, which would run inside the deploy.

**squawk lints every migration** (`.squawk.toml`), in `pnpm database:check`:
for a lock that would hold up the app, like an index on an existing table
(`require-concurrent-index-creation`), and for a change the old version
can't survive, like a dropped column (`ban-drop-column`). When one is safe,
say why on the line before the statement, then the rule it breaks:

```sql
-- customers has a few hundred rows
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX "customers_email_index" ON "customers" ("email");
```

**The journal's timestamps stay in order**, which `pnpm database:check`
checks. Drizzle applies only the migrations timed after the newest one a
database has, so one generated on a branch before another merged comes out
older, and would never run in production: generate it again on top. The
upgrade test fails it too, since the database ends up without it.

Once production's rows get big or varied enough that sample rows stop
standing in for them, rehearse each PR's migrations on a copy of
production too: copy it nightly into a second Railway environment, and
apply the branch's migrations to a copy of that in CI, timing each
statement.

### By hand

- **`pnpm database:sql "<query>"`** runs one query against the checkout's
  database, in a session that's read-only by default (a query that turns
  that off can still write), and prints the rows. For anything
  more, a `psql` of your own reaches it at
  `node source/database/local/server.ts url`. Write only to your own
  checkout's database.
- **`pnpm database:reset`** deletes the checkout's database and migrates a
  new one from empty.
- **`pnpm database:seed`** puts sample rows in it, to try things out on
  (`source/database/seed/seed.ts`, run by `workbench/scripts/seed.mjs`
  through Vite's module runner, so it can use the `@/` paths). **Every
  table gets a seeder, in the same change that adds the table**, the app's
  own in `seed/app.ts` (`APP_SEEDERS`), written out by hand, which
  replaces its rows, so seeding again is safe, and covers every state a
  screen shows, as `seed/users.ts` does for the users and their sessions.
  A table whose rows nothing should make up, like a log a job writes, goes
  in `APP_UNSEEDED` instead, with why. The
  seeded rows are what each branch's migrations first run over, in every
  checkout's database as `pnpm dev` starts, so an unseeded table is one a
  migration is never tried on before CI. Its test seeds an empty database,
  and fails on a table that's in neither, so a schema change that breaks
  the seed, or a table without one, fails `pnpm check`.
- **Production's** is in Railway's dashboard: the Postgres service's Data
  tab. It's only on Railway's private network, so a script that writes to
  it runs on the app's service, with `railway ssh --service app --
  <command>`, which has `DATABASE_URL`.

### Restoring production

**Production's database has point-in-time recovery**, from the first
apply (`.railway/railway.ts`). Postgres sends every change to the
`Postgres-PITR` bucket as it happens, with a full backup each week and a
differential one each day, so it can be restored to any moment in about the
last four weeks, starting from the first backup. Rolling back a deploy
doesn't roll back a migration, so data a migration, a script or a person
changed wrongly comes back this way, from the moment before, losing every
write since.

A restore moves production, so it's the human's to decide. It goes in four
steps:

1. **Restore into a new service**, which leaves the database as it is:

   ```bash
   railway postgres pitr restore --service Postgres --at 2026-11-20T15:04:00Z --new-service-name Postgres-restored
   ```

   The time is in UTC, or an offset back from now like `2h`.
   `railway postgres pitr status --service Postgres` shows the range there
   is to restore from, and the database's Backups tab on Railway does the
   same with a date picker.
2. **Check the restored data**, in the new service's Data tab, before
   anything points at it.
3. **Switch the app over in `.railway/railway.ts`**, in a PR: declare the
   restored service, point the app's `DATABASE_URL` at it, and give it
   point-in-time recovery as `Postgres` has it, with a bucket of its own,
   since a restored database doesn't archive until it's turned on. Until the
   file names the restored service, every push's apply fails, since it
   would delete it, which CI refuses. Merging deploys the app against it.
4. **Delete the old database last**, once nothing needs it, with the
   destructive apply the human runs (`workbench/commit-and-deploy.md`, "CI
   and deploys").

### Local development

**A fresh clone runs with `pnpm install && pnpm dev`**, on a Mac or on
Linux, with no Docker. There's no credential to set: `pnpm dev` starts the
checkout's own Postgres, applies the branch's migrations to it, and serves
on http://localhost:3000. The tests start it too, and make their databases
on it.

- **It's a Postgres 18 from npm**: `embedded-postgres` brings the binaries
  for the machine it's installed on, and `source/database/local/server.ts`
  makes the server with `initdb` the first time and starts it with
  `pg_ctl`. It runs in the background, like a database in Docker would,
  until `pnpm database:stop`, a restart, or half an hour with nothing
  connected, and `pnpm database:reset` empties it, on the port it had. It
  sorts text with ICU's
  `en-US`, as production's `en_US.utf8` does, and allows 500 connections,
  as Railway's does, each process of it holding at most 100 files open
  (`max_files_per_process`, a thousand by default), so even 500 can't use
  up the files a Mac lets all its processes open at once.
- **It stops itself once it's idle**: whatever starts it gives it a watch,
  a process of its own beside it (`local/idle.ts`), which counts what's
  connected every minute and stops the server once nothing has been for
  half an hour. Whatever needs it next starts it again, with its data, in
  about a second. A dev server holds a connection for as long as it runs
  (`local/hold.ts`), so it's never stopped under one. In
  `pg_stat_activity` the dev server's connection is `app dev server`, and
  the watch's own `app idle watch`.
- **A dev server starts it again when it's killed**, as it is when an
  agent's session that started it ends while `pnpm dev` runs on in another
  terminal (`local/hold.ts`). Requests wait the second or so it takes, 15
  seconds at most, and the workflows start again within a minute. Only what
  was written in the last second or so may be gone, since it doesn't wait
  for the disk. **`pnpm database:stop` is left alone**: a dev server that's
  running says so, and carries on once `node
  source/database/local/server.ts start`, a test or anything else starts
  it. One that won't start is tried five times, over 15 seconds, and then
  left the same way, with the reason in the dev server's output.
- **Each checkout has its own**, with its data, its port and its log in
  `.postgres/` (ignored by git), so a branch's migration never lands under
  another worktree's code. Its port is picked free the first time and kept
  in `.postgres/port`. **A Mac runs at most 32 of them**, across every
  repo that uses this setup: each holds
  one of macOS's System V shared memory segments, and the 33rd fails to
  start, saying every shared memory slot is taken. Under a test,
  vitest prints `No test files found` first, and that error under it.
  `pnpm database:stop` in a worktree whose branch has merged gives its
  slot back at once. **A killed server's slot clears itself**: one killed
  outright, as when an agent's session ends, leaves its slot taken, so
  starting any checkout's Postgres on a Mac first clears those
  (`local/leftovers.ts`), and says how many. It clears only what's surely
  a dead Postgres's of yours, and leaves whatever it can't tell, so never
  clear one by hand with `ipcrm` unless its processes are gone.
  **So do its semaphores**, which run out the same way: macOS allows 87,381,
  each server holds 612, and one that's killed and whose checkout is
  deleted leaves them until the Mac restarts (`local/semaphores.ts`). `node
  source/database/local/server.ts semaphores` lists whose they are, and
  removes none. Never clear those by hand: removing a running server's
  breaks it.
- **As root**, as a cloud sandbox's shell may be, Postgres runs as a
  `postgres` user, made if it's missing, since it refuses to run as root,
  with its data in the system's temporary folder.
- **The dev server only ever uses the checkout's database**, whatever
  `DATABASE_URL` says (`appDatabase()`), so it can't reach production's by
  accident.
- **Logging in works with nothing set up**: a dev server with no Infra
  test key logs in through an in-memory stand-in, which emails nothing
  and shows the code and the link on the page. With a test key of the
  project's (`INFRA_TEST_KEY` in the checkout's `.env`, from
  `.env.example`), it goes through Infra's test mode instead, the same
  calls production makes, still emailing nothing. A worktree with no
  `.env` of its own reads its main checkout's. A dev server never takes a
  secret key, so it can't email real people (`source/backend/infra/`).
  **The toolbar shows only with a test key Infra takes**: the stand-in
  keeps no comment, so a dev server on it has no toolbar
  (`source/frontend/components/toolbar/`).
- **The production build is CI's to run**, never your own computer's
  (`workbench/commit-and-deploy.md`, "What runs on your own computer"). Its
  smoke test starts the build as Railway does, `source/node.ts` and all, on
  a new, empty database, and checks every page and the cache headers
  (`workbench/scripts/smoke-test.mjs`). Where there is a build, in
  `output/`, `pnpm preview` runs it the same way on the checkout's database,
  at http://localhost:3001.

## The verification loop

```bash
pnpm format                          # biome: format, lint, organize imports
pnpm typecheck                       # TypeScript 7, with --noEmit
pnpm database:check                  # when the change has a migration
pnpm exec vitest run <file>          # the one test file you're writing, alone
pnpm dev                             # http://localhost:3000
```

That's the whole loop on the machine you're working on. The rest of the
full check, `pnpm check` (`workbench/scripts/check.sh`: the whole
`pnpm test`, the upgrade test, `pnpm build` and `pnpm smoke-test`), runs
only on CI, on every push to a PR: push, and CI's `check` is the gate. On a
Mac or Windows the commands refuse it, and a second test file with the
first (`workbench/commit-and-deploy.md`, "What runs on your own computer").
A local test that fails under load, timing out or failing by the hundred,
is the machine, not the code.

**Tests** are `*.test.ts` files under `source/`, run by vitest in Node with
`vitest.config.ts` (not `vite.config.ts`, whose plugins build the app). Put
them in a `tests/` folder beside the code they cover, like
`source/backend/tests/`. Code that queries the database runs against a real
Postgres, in a database of each test's own: `await testDatabase()`
(`source/database/tests/support/database.ts`) copies a template that every
migration was applied to once per run (`setup.ts`, Vitest's global setup),
and drops the copy when the test finishes. So a route is tried on real rows
through the whole API, with `testApi()` (`source/backend/tests/support/api.ts`):
the API as the server mounts it, on a database of the test's own, the
bucket's bytes in memory, the workflows recorded rather than run, in
`started`, and Infra's stand-in, called through the typed client, as
`source/backend/health/tests/routes.test.ts` does. A route that needs
someone logged in gets them through the stand-in, as
`source/backend/auth/tests/routes.test.ts` does: its logins answer
their code. A workflow that needs
DBOS itself is tested as `source/backend/workflows/tests/engine.test.ts`
is. The server is the checkout's own, here and in CI, which the setup
starts when it isn't running.

Files in the same worker share packages. The app loads afresh for each
file. `source/database/tests/support/shared-worker.ts` restores spies,
timers and stubs and flags unexpected changes to globals, the environment
and the working directory. It can't detect changes inside a package's
objects. List a file that changes process-wide package state under
`ISOLATED` in `vitest.config.ts`, as for DBOS and tracing. A test
that reads the code itself parses it with `parse`
(`source/frontend/tests/support/parse.ts`), TypeScript 7's own parser.

**A test fails only when something's wrong.** One that fails at random costs
everyone a round of CI, so:

- **Wait for the thing itself**, never for a time: `vi.waitFor`, an event, or
  a promise the code answers. What leaves a screen takes a moment to go, so
  wait for that too.
- **A page with timers of its own gets Vitest's clock**:
  `vi.useFakeTimers({ shouldAdvanceTime: true })`, moved on with
  `vi.advanceTimersByTimeAsync()` in place of sleeping. A test that names a
  date sets the day as well (`now`), or it fails once that date has passed.
- **Close what it opened.** Unmount a page once what it's loading has landed,
  and call `closeAllConnections()` on a server it called with `fetch`, which
  keeps its connection open for seconds.
- **Order rows by more than when they were made**: two can share a
  millisecond.
- **Load a page's code in `beforeAll`** when a test imports it itself, since
  loading counts toward the test's limit.
- **Every test and every hook has 15 seconds** (`LIMIT`, `vitest.config.ts`),
  to end one that's stuck rather than to time a slow one. One that takes over
  half of it on CI does less, or gets a longer limit of its own with the
  reason in a comment. Runners vary twofold.
- **A stand-in for a file of the app's own keeps the rest of it**
  (`importOriginal`), since another app's has more in it. CI refuses one that
  doesn't, and `node workbench/scripts/stand-ins.mjs --fix` changes it; the
  top of that file says how one that can't is let off.
- **An answer made up in the API's place has the type the app gives it**
  (`satisfies`, with the type its query exports), so a field added later
  fails the typecheck in seconds rather than the test.

## What biome enforces — don't hand-manage style

`pnpm format` applies these mechanically. Never spend effort on them — just
run it:

- No semicolons, double quotes, no trailing commas
- 4-space indentation, 80-character line width
- `import type` for type-only imports; imports kept sorted
- `const` over `let` where possible
- Unused variables and imports are errors; `any` is an error
- Markdown and JSON are formatted too

### No committed file may be one `pnpm format` always rewrites

Every committed file is in one of two states: **excluded from the formatter**
in `biome.json`'s `files.includes`, or **committed in the shape the formatter
produces**. Generated files that a tool rewrites on its own (TanStack
Router's `routeTree.gen.ts`) get excluded when they arrive; ones written
once, like drizzle-kit's migration snapshots, are formatted as they're
committed; anything a human
maintains stays formatted. If `pnpm format` on a clean tree reports a file
you didn't touch, fix it in a commit of its own rather than letting it ride
into an unrelated change.

Everything below is judgment biome _can't_ check — it's on you.

## Conventions

### Group related code together with descriptive comments

```typescript
// The posts, newest first, without drafts
const posts = await getPosts()
const published = posts.filter((post) => !post.draft)

// The projects each post links to
const projects = await getProjects()
```

### Use shorthand destructuring

```typescript
// Good:
const [post] = await database.select().from(posts).where(eq(posts.slug, slug))

// Bad:
const post = await database
    .select()
    .from(posts)
    .where(eq(posts.slug, slug))
    .then((rows) => rows[0])
```

### Use explicit logic instead of shorthand

When two paths are alternatives, write both arms:

```typescript
// Good
if (condition) {
    action()
} else {
    fallback()
}

// Bad — is the tail the `else`, or does it run either way?
if (condition) {
    action()
}
fallback()
```

This holds when the `if` arm `return`s or `throw`s too: keep each arm's exit
inside that arm. **The carve-out** is a genuine guard clause — validate and
bail at the top of a function, where nothing below belongs to the other case:

```typescript
// Fine — there is no "else"
if (post.draft) {
    return
}
```

### Never use type assertions unless absolutely required

Type assertions (`as`, `!`) should be used **almost never**. Needing one is
almost always a signal that something is mistyped upstream:

- **Wrong or loose type at the source?** Fix the declaration, the schema, or
  the generic — not the use site.
- **Value needs narrowing?** Use runtime checks (`typeof`, `in`,
  `Array.isArray`, `=== undefined`) or a discriminated union.
- **Data crossing a boundary** (a post's frontmatter, a webhook payload, an
  API response)? Parse it with a zod schema instead of asserting its shape.

The rare legitimate case deserves a comment explaining why it's safe.

### Zod where data comes in

**Parse with zod wherever data comes into the code from something
TypeScript can't vouch for.** TypeScript checks what the code itself
writes, at build time; it can't see what arrives while the server runs. So
a value is parsed with a zod schema where it comes in:

- **What the API receives**: a body, path parameters, a query string,
  through `validated()` (`backend/failures.ts`), never
  `await context.req.json()` with a type laid over it. The server checks
  every request, since scripts and agents call it too, not only our pages.
- **The environment**: variables read together are parsed with a schema
  named for them, by their names, like `storage/index.ts`'s
  `storage_environment`. One read alone is checked where it's read, as
  `DATABASE_URL` is.
- **Rows from raw SQL** (`client.query()`, `database.execute()`), which come
  back untyped: parsed, never typed with a generic like
  `client.query<{ taken: boolean }>()`. Rows from Drizzle's query builder
  are typed by their tables already. **A raw expression in a Drizzle
  select, `sql<T>`, states a type nothing checks**, so its SQL pins that
  type: a comparison is a boolean already, and anything else is cast to the
  type it claims (`::integer`, `::text`). `count()` and `sum()` answer
  `bigint` and `numeric`, and `round()` and `extract()` `numeric`, which pg
  hands over as strings: a `sql<number>` over one without `::integer` is a
  string at runtime.
- **Outside services**: their responses and the webhooks they send, parsed
  inside the service's wrapper, so its callers get typed values.
- **Anything stored and read back by a later version of the code**: a
  workflow's input (`defineWorkflow` checks it) and a step's result, a JSON
  column, a file (`storage/kind.ts`'s `json(schema)`), localStorage. The
  code that wrote it may be older than the code reading it.
- **Failures read in the browser** (`frontend/queries/failures.ts`), since
  one may be Railway's own page rather than the API's answer.
- **A form, before it's sent**, with the same schema its route checks with
  (`source/utilities/schemas/`), only so it can say what's wrong at once.
  The route checks it again regardless.

`.parse()` when it must fit, and `.safeParse()` when not fitting is a case
to handle. **When a schema exists, its type comes from it**: `z.infer`,
named in PascalCase below the schema's snake_case name, never a second
declaration of the same shape. A related shape comes from it with
`.pick()`, `.omit()` or `.extend()`.

**Everywhere else, a type is TypeScript's**, inferred from whatever already
defines the shape:

- **A row**, from its Drizzle table (`typeof posts.$inferSelect`).
- **What the API answers**, from the typed client (`InferResponseType`). A
  page doesn't parse what our own API sends back: the client's types are
  the contract, checked at build time, and the page and the API are built
  and deployed together.
- **A constant**, from its value (`as const`).
- **What a function answers**, from its return type, an `OperationResult`
  when it can fail (below).

A type is written out by hand (`type Station = { … }`) only when nothing
defines it. Data the code makes up itself, like a list typed into a
component, needs no schema: nothing outside can hand it a wrong shape, and
a schema that nothing parses only looks like a check.

### Tagged results for expected failures

Functions that can fail in expected, recoverable ways return an
`OperationResult` instead of throwing. It and `AsyncOperationResult` are global
types, declared in `source/globals.d.ts`, so no file imports them.

```typescript
async function getPost(slug: string): AsyncOperationResult<Post, "not-found"> {
    const [post] = await database
        .select()
        .from(posts)
        .where(eq(posts.slug, slug))

    if (post === undefined) {
        return { ok: false, error: "not-found" }
    } else {
        return { ok: true, data: post }
    }
}
```

Callers handle every outcome explicitly:

```typescript
const found = await getPost(slug)
if (!found.ok) {
    return found
}
const post = found.data
```

- **Always name the `Err` type** — a literal union
  (`"not-found" | "unpublished"`) when the name is the whole story, a
  structured object when the caller needs context.
- **Don't return bare sentinel unions** (`Promise<Post | "not-found">`). They
  collapse when the success type overlaps the sentinel (`string | "missing"`
  _is_ `string`) and can never carry a payload.
- **Not every string union is a failure.** `"active" | "retired"` are peer
  outcomes, not a result.
- **A result that's stored and read back**, like a workflow step's, is
  parsed as it's read, with a schema of its own
  ([Zod where data comes in](#zod-where-data-comes-in)).

Reserve `throw` for genuinely unexpected failures — things no caller could
meaningfully handle.

### Logging and tracing

Log with `console.*`; Railway keeps each deployment's logs (`railway logs`,
in a checkout linked with `railway link`, or the Railway MCP's `get-logs`).
Two rules regardless of where logs go:

- **Every `catch` logs**, including errors you handle, retry, or deliberately
  ignore. So does every external call's outcome, with its status.
- **Keep the message a static string** and put the variables in an object
  beside it: `console.error("Feed fetch failed", { url, error })`. An
  interpolated message can't be grepped back to its call site and splits one
  failure into many signatures, on the log and on the trace (below). And
  what a customer wrote is only ever a field's value, so it can't pass for
  a line of the app's own.

**People's details yes, secrets no.** Logs and traces carry the customer
details that help debug: who it was about, what they searched for or
submitted, the message or payload that failed, and what the other service
answered. Only the people on the Railway project read them, who can read
the database beside them too, so leaving someone's email out hides it from
no one and costs whoever is finding out what went wrong.

What lets someone in or moves money is not a customer's detail, and never
goes in, whoever reads it: passwords and hashes, session cookies, API keys
and tokens, OAuth's `code` and `state`, login links and codes, signed
links' signatures, webhook secrets, authorization headers, and card and
bank numbers. **Don't hand one to `console` or a span.** Leave the field
out, or, for a route whose body has one, say so:
`validated("json", schema, { holds_secret: true })`. A route that takes a
login's code has to: a `code` that's a number, or that has a `message`, a
`detail`, a `title` or a `type` beside it, is logged as the error's it
almost always is.

Under that is a net, `source/utilities/logs/`, for what slips through, like
an address with a key in it inside another package's error, or a card
number a customer types into a message. On the server, every line and every
span loses what has a secret's name or a secret's shape as it's written
(`[secret]`), and a failed query is logged with its values unless its
statement names a table that keeps secrets, or writes or looks by a column
that does. A column that says whether starts with `has_`, `is_` or `via_`,
so `via_token` isn't taken for a token. It can't tell a secret with neither
name nor shape: a link someone wrote in a message can let in whoever has
it, so a failed query's values have each link cut to its site, and what
sends a message logs its words with `withoutLinks()`
(`source/utilities/logs/links.ts`), which does the same. **An app's own go
in `source/utilities/logs/app.ts`** the day they're added: the parameter of
a link that opens someone's own page, a column, the path of a private feed.
A pattern there runs on what anyone sends, so nothing in it repeats without
a bound: `\s{0,8}`, never `\s*`, inside a lookbehind or before something
that may not come.

**Log what failed, was refused, was tried again or was skipped, in full,
and what worked in a line**, with IDs. Long values are cut, at 2,000
characters each and 16 KB a line, the longest first, so who sent it and
where from stay whole. And anyone can send a body made to be slow to read,
on the server's one thread, so no more than 32 KB of a line is read for its
secrets, nor 64 KB of a span, whatever was sent
(`source/utilities/logs/work.ts`): what's past that is left out, and says
`not read`, as is JSON of over 256 KB, whole. `backend/tests/hostile-bodies.test.ts` holds the server to it.
A lot is logged already:

- **Every request that's refused** (`A request was refused`) or whose route
  throws (`A route threw`), with the call, the IP address and browser, who
  was logged in, the body they sent, and why (`backend/failures.ts`).
  A route says who its request is about, as soon as it knows, and logs
  nothing more: `about(context, { contact_id, email })`
  (`backend/request-facts.ts`).
- **Every try of a workflow's step that throws, and the run once it gives
  up**, with the run's input (`backend/workflows/define.ts`).
- **Every webhook turned away**, with its payload (`backend/webhooks/`).
- **An error that nothing handled**, thrown or a promise's (`The server
  crashed`), and then the server exits 1, so Railway starts it again
  (`source/utilities/logs/crash.ts`).

**Name a field as every other line does**, so one person or one run is
followed through all of them by searching its value:

| Field                                   | What it holds                                                          |
| --------------------------------------- | ---------------------------------------------------------------------- |
| `contact_id`, `order_id`, …             | The record it's about, by the ID the database has                      |
| `name`, `email`, `phone`                | Whom it's about, or whom it was for                                    |
| `user_id`, `user_email`                 | Who on the team was logged in, or did it                               |
| `ip`, `user_agent`                      | Where the request came from                                            |
| `submitted`, `searched`, `payload`      | What someone sent, what they looked for, what a webhook said           |
| `workflow`, `run_id`, `step`, `attempt` | The run, and where it was                                              |
| `job`, `event`, `input`                 | The job or the event, and what it was given                            |
| `service`, `status`, `answer`           | The other service, the status it answered, and what it said            |
| `reason`, `problem`                     | Why, as a word the code branches on, and in a sentence                 |
| `error`                                 | What was thrown: the error itself, never its message put into a string |

On Railway each line is JSON (`source/tracing.ts` sets it up), so
`railway logs --filter "@email:ada@example.com"` finds every line about
someone, `@submitted.phone:…` one inside a field, and
`@error.code:23505` an error by its code. In a dev server and the tests,
`console` prints as it always does.

- **In the server's logs only.** Never copy why something failed, and whom
  it was about, from there into what a route answers, the browser's
  console, or another service, analytics among them: people who can't read
  the database read those. An app
  that sends its logs or traces somewhere besides Railway sends these
  details there too, so that's the owner's to decide first.
- **They stay until the logs run out**, even once the person is deleted. A
  log can't be cleaned one person at a time, so deleting someone takes
  them out of the database at once and out of the logs and the traces only
  as Railway drops them: after 7 days on its Hobby plan and 30 on Pro. An
  app that tells people how long it keeps their details counts that.
- **Not a copy of what's kept elsewhere**: a call to an AI model that
  fails logs its own ID, what it was for and its error, where the app
  keeps the whole of what was asked and answered.

**Traces go to Railway's Traces page** while tracing is on for the service
(`tracing` in `.railway/railway.ts`, a preview behind the account's Tracing
beta), from OpenTelemetry in the server, which `source/tracing.ts` starts
before anything it instruments is imported: the start command,
`package.json`'s `start`, loads it with `--import`. It's traces only, since Railway keeps logs and metrics itself,
and most of a trace needs nothing from the code that runs in it:

- **Every request** the server answers is a span, inside the trace
  Railway's edge started (its `traceparent`), named for its route: a Hono
  app's by `traceRoutes` (`utilities/tracing.ts`), first in each app the
  server hands requests to, so `GET /api/workflows/runs/:id`, a page by its
  path (`source/node.ts`) and the admin as `/admin/*`
  (`source/server.ts`). A route that answers many addresses with one
  handler, like a `*`, names itself with `nameRequest`. A request the MCP's
  tool makes of the API in-process is a span inside the MCP's.
- **Every query** (`pg`, the app's and DBOS's) and **every call out**
  (`fetch`, `http`) is a span inside whatever's running. One outside any
  span isn't traced, so DBOS's polling of its queues isn't.
- **Every workflow run** is a trace of its own, named for its workflow,
  with a span for each step inside it, named for the step: DBOS's own spans
  (`tracingEnabled` in `backend/workflows/engine.ts`), each with its run's
  ID as `dbos.operation.workflow_id`. A route's log of the run it started
  has that ID. A runner a minute or more apart traces each turn, as
  `runner <name>` (`backend/workflows/runners.ts`).
- **What's logged while a span runs is kept on it**, as an event named for
  the message with the rest beside it, and the log line has the trace's ID
  as `trace_id`, so a log line leads to its trace and a trace has its own
  logs. An error logged marks the span `app.error_logged`.
- **Who a request is about is on its span**: whoever's logged in, as
  `app.user_id` and `app.user_email`, and what its route gives `about`, like
  `app.contact_id` (`describeSpan`, `utilities/tracing.ts`).
- **A route that throws** marks its span failed, with the error and its
  stack (`recordError`, which `backend/failures.ts` calls).

For work worth a span of its own inside those, wrap it:
`await traced("import contacts", () => importContacts(database))`
(`utilities/tracing.ts`). A span's name is static, as a message is, and what
varies is an attribute. A span carries people's details and no secrets, as
a log does ("People's details yes, secrets no", above): the addresses a
request came in on and called out to keep their queries, someone's email
or what they searched for among them, less the secrets, which every span
loses as it ends (`scrubSpan`, `utilities/logs/console.ts`). A query's span
keeps its SQL, not its values, which would be a copy of the database; one
that failed says them.

**Reading production's**, as an agent: the Railway MCP's `list-traces`,
which filters with Railway's log syntax (`@status:error`,
`@app.user_email:ada@example.com`, `@http.route:/api/workflows/runs/:id`, `@duration:>500`, `@app.error_logged:true`,
`@dbos.operation.workflow_id:<id>`), then `get-trace` with a trace's ID, for
its spans as a tree; `get-tracing-coverage` shows what the app's own spans
cover; `railway trace list --json` does the same from a shell. A response
Railway traced carries its trace's ID in `x-railway-trace-id`. **Where
there's a build**, in `output/`, `OTEL_TRACES_EXPORTER=console pnpm preview`
prints each span as it ends; a dev server and the tests trace nothing, and the
smoke test checks the build sends its spans to a collector of its own.

**What's trying to reach the app and can't is in the logs**, so look there
first when a webhook "never arrives", a link is said to be broken, or a
page fails for someone (`source/backend/misses/`). Each is one line: method,
host, path, query, IP address, user agent, referrer, body type and size,
and the names of any signature headers (`signed_with`), never their values.

- **`A request missed that looks meant for the app`**, a warning: nothing
  answers it, and it carries a webhook's signature header, sends JSON, is
  under `/api`, or came from one of the site's own pages (its `because`).
  The fix is the address the sender has, or the route.
- **`A request missed`**, information: nothing answers it, and nothing
  says it's meant for the app, like an old link from another site.
- **`A request failed`**, an error: answered 500 or more. What went wrong
  is logged just before it, where it happened.

What scanners try on every site (`.php`, `/wp-*`, `/.env`, `/.git`) is
never logged, unless it's signed like a webhook (`misses/sort.ts`).
`railway logs --lines 1000 --filter "A request missed"` lists the latest
misses, and `--filter "looks meant for the app"` the ones that matter.
Railway's own record of every request, with its status but none of what
says who sent it, is `railway logs --http --filter "@httpStatus:404"`.

### Name every click on the dashboards

**Every button, link, menu's item, tab, switch and checkbox on the
dashboards carries a `data-track`, `<screen>-<action>` in kebab case**,
like `settings-team-add`. The pages' script counts a click by that name
(`source/frontend/visitors/`), and keeps no text inside `data-private`, so
an unnamed button on the admin is only `button` in the analytics.
`components/dashboard/tests/naming.test.ts` fails a dashboard file with a
clickable that has none. A component that draws a button from its props
takes a required `track` prop and passes it on as `data-track={track}`.
`components/dashboard/README.md`, "Every click has a name", has the
details. On the public pages a `data-track` is how a funnel's step names a
click, and a `data-section` names a part of a page, which a click and a
leave say they were in (`source/frontend/visitors/README.md`).

### File naming and structure

- **kebab-case** for every file name.
- **The noun is the folder, the verb is the file.** `posts/render.ts`, not
  `render-post.ts` beside `posts/`. Group three or more siblings that share a
  noun into a folder; don't nest preemptively.
- **Keep files under 500 lines.** Split a file when it mixes unrelated
  concerns.

### Spelling

American English throughout — identifiers, comments, strings. `AGENTS.md`
owns the rule.

## Each part's own guide

A directory's `README.md` owns its deep context. Read it before changing
anything there, and keep it current in the same change:

| Working on                                     | Read                                             |
| ---------------------------------------------- | ------------------------------------------------ |
| Logging in, the team, and who may do what      | `source/backend/auth/README.md`                  |
| Your files, and what's in the bucket           | `source/backend/files/README.md`                 |
| The database's folder, part by part            | `source/database/README.md`                      |
| Background work, schedules, events, runners    | `source/backend/workflows/README.md`             |
| A change to many rows, started on purpose      | `source/backend/jobs/README.md`                  |
| Another service posting to the app             | `source/backend/webhooks/README.md`              |
| The site's analytics                           | `source/backend/visits/README.md`                |
| What the pages' script records                 | `source/frontend/visitors/README.md`             |
| Sending the team notifications                 | `source/backend/push/README.md`                  |
| Turning notifications on, an iPhone's too      | `source/frontend/notifications/README.md`        |
| Screens kept current as the data changes       | `source/backend/live/README.md`                  |
| Live settings, changed while the app runs      | `source/backend/settings/README.md`              |
| What a live change reads again                 | `source/frontend/live/README.md`                 |
| Claude connecting to the app                   | `source/backend/mcp/README.md`                   |
| Calling Superforge Infra, and login through it | `source/backend/infra/README.md`                 |
| The toolbar and its comments                   | `source/frontend/components/toolbar/README.md`   |
| The admin's frame, and a screen in it          | `source/frontend/components/dashboard/README.md` |
| The Railway project                            | `.railway/README.md`                             |

A feature the app adds gets a README of its own when its context can't be
read from its code, and a line under "This app's own" in `AGENTS.md`,
never in this table, which is the template's.

## Before you call it done

- **Search before you declare.** Re-declared types, zod schemas, helpers and
  constants are the highest-cost decay, because duplicates diverge silently.
  Import the canonical one, or extend it with `.pick()` / `.extend()`.
- **Dead code** — exports nothing imports, functions whose only caller you
  just deleted.
- **Comments narrating obvious code.** Comments explain non-obvious intent;
  descriptive group comments (above) are the wanted kind.
- **Suppressed errors** — an empty `catch`, a `@ts-expect-error` without a
  reason.
- **Formatting** is biome's job. If style problems survived, the gate didn't
  run.

## Backward compatibility

When changing existing code and nobody mentioned backward compatibility:

- **Other callers?** Refactor them if that's cleaner.
- **Unsure?** Stop and ask.
- Never build in backward compatibility unless explicitly requested.

The one exception is **a published URL**. A page's address may be linked
from emails, ads, other sites and search results, so renaming a slug or
moving a route needs a redirect from the old path, once the site is
live.

## Keeping this current

If a convention here fights reality, fix it in place when the correction
is small and certain, and otherwise tell the human what's wrong
(`AGENTS.md`, "Keep things current as you go").
