# The app's MCP

An MCP server at the app's own `/admin/mcp`, so Claude, on a laptop, in a
cloud session or in claude.ai, can read the app's data and work in it as
one of the business's own people. It's MCP's Streamable HTTP without
sessions: each request gets a server of its own and a plain JSON answer,
so a deploy loses nothing.

**Why `/admin/mcp`, not `/mcp`.** This MCP is the admin's: it's for the
business's own people, as the admin is, so it sits under `/admin`. `/mcp`
is left free on purpose, for an MCP the business may one day give its
customers, logged in as one of them, with tools of its own and tokens of
its own. Infra signs each of Claude's tokens for the address Claude asked
to use, and this MCP takes only those for `/admin/mcp`
(`backend/auth/agents.ts`), so the two never open each other. Until a
business builds one, `/mcp` answers nothing. The path is `MCP_PATH`
(`utilities/schemas/agents.ts`), which everything that names it reads.

## How Claude connects

**Nobody sets anything up, or pastes a token.** Add the app's
`https://<its domain>/admin/mcp` to Claude once: as a connector on claude.ai
(Settings, Connectors), which reaches claude.ai, the desktop app, cloud
sessions and scheduled tasks, or in Claude Code. Then:

1. Claude calls `/admin/mcp` and is told to log in: a 401 with
   `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/admin/mcp"`.
2. Claude reads where to log in, the app itself
   (`backend/agents/oauth.ts`), and opens the browser at the app's
   `/oauth/authorize`, which Superforge Infra answers through the app.
3. The browser lands on the app's own Allow page, `/connect/<id>`. Someone
   on the team logs in there if they aren't already, and allows Claude
   to read, or to read and act.
4. Claude gets a token Infra signed, and refreshes it on its own, so they
   log in once. Their account page lists the connection, and Disconnect
   ends it within ten minutes.

### Any other app, with a warning

**Any app may ask to connect the same way, not only Claude.** Infra has
checked some, like Claude, ChatGPT and Composio, by the exact address their
access goes to, and says which with `client_checked`. That alone decides
what the Allow page shows, never the app's name, which one Infra hasn't
checked makes up for itself:

- **A checked app** is let in by its name, with Allow or Allow reading
  only.
- **An unchecked one** gets a page that warns of it before any button
  (`frontend/components/site/connect/unchecked.tsx`): what it calls
  itself, as plain text in quotes, and the whole address its access goes
  to, or that it's an app on this computer. Reading only is the main
  button. Letting it change things is a second step, which says what it
  could do, and the only place the page sends `act_confirmed: true` from.
  No button that lets it in works for the first second after it appears,
  or after the window comes back to the front, so a double-click can't.
  Declining it stays on the page: the API answers no address to go to.
- **The API doesn't take the page's word**: `POST
  /api/connect/:request_id/allow` with `act` for an unchecked app and no
  `act_confirmed: true` is refused 400 `act-not-confirmed`, and Infra
  refuses it too (`backend/agents/routes.ts`).
- **The account page's Connected apps** marks an unchecked one, with where
  its access goes.

An app on someone's own computer, whose access goes to `localhost`,
`127.0.0.1` or `[::1]`, is never a checked one, whatever it calls itself,
Claude Code included, since Infra can't tell apps there apart: it gets the
warning, reads only unless they choose more, and changes things only by the
second step.

`unchecked_clients: true` (`backend/infra/index.ts`) is what lets them
ask. An app that wants only the checked ones takes it out, and Infra
refuses the rest.

A dev server connects the same way with an Infra test key
(`INFRA_TEST_KEY`), at `http://localhost:3000/admin/mcp`. Without one, the
stand-in can't log Claude in.

### Without a browser: an API token

Logging in this way needs a person to click Allow in a browser. What
can't, like a script, a scheduled job or another platform's agent, calls
the API under `/api` with an API token instead: someone on the team makes
one on their account page, named, to read or to read and act, lasting
until it's revoked or for 30, 90 or 365 days, and it's shown once. It's
sent as `Authorization: Bearer api_…`, in place of Claude's token, acts as
the person who made it, with the same `read` and `act`, and is refused by
`inBrowser` as Claude's is. Only its SHA-256 is kept, in `auth.api_tokens`
(`backend/auth/api-tokens.ts`); the account page lists each with when it
was last used, and Revoke ends it at once, with the sessions the login
links it made started.

```bash
curl -H "Authorization: Bearer $API_TOKEN" https://<its domain>/api/users
```

`/admin/mcp` takes one too, for an agent whose MCP client sends a header
it's given rather than logging in: the MCP asks the API who a token logs
in, and its tools call the API with it, so it does there what it may do
here. Claude, which can log in, connects as above instead, so its person
never handles a token.

## How it works

- **It's a client of the API, not of the database.** Each tool calls the
  routes under `/api` in this process, with the token Claude brought,
  which `loggedIn` takes in a cookie's place (`backend/auth/agents.ts`).
  So Claude can do what its person can through the API, with the same
  checks, and the MCP holds no logic of its own
  (`workbench/writing-code.md`, "Headless").
- **What the person allowed is enforced on every call.** `read` makes
  `GET` requests only (403 `read-only` otherwise), and `act` allows
  non-`GET` requests (including `POST` dry runs). No token, whatever it
  allows, changes who can log in, ends anyone's session, makes an API
  token, lets Claude in, approves a held job, or changes a `people_only`
  setting: those routes take `inBrowser` or `refuseUnlessThemselves`
  (403 `browser-only`). With `act`, and a role that may
  change the team, Claude may make someone a login link
  (`POST /api/users/:slug/login-links`); the session it starts ends when
  this connection does, and can't make a link, a token or let Claude in
  until its person logs in with their email (`backend/auth/README.md`, "A
  login link for someone").
- **And never more than their role.** Each route of the business's names
  its area (`permitted`, `backend/auth/logged-in.ts`), and Claude reaches
  it only as far as the person's role does (403 `not-permitted`, saying
  the area and level it needed). `list_routes` leaves out the routes the
  role or token scopes can't reach, the ones only a browser may call
  (`inBrowser`) and the ones with no login check at all, like starting a
  login, and says the area and level of each one it lists. When nothing
  matches, `list_routes` returns the same actionable message whether the
  path is missing, restricted, browser-only, or unauthenticated (never
  leaking whether a hidden route exists): it notes that visibility can
  depend on the caller, suggests a broader `list_routes` call and
  `GET /api/auth/session` to inspect permissions and scopes, and suggests
  proposing a reusable API and MCP fix if an authorized capability is
  missing. `call_api` refuses anything but a `GET` itself for a
  connection that may only read, before the API would, so a read-only
  connection can't reach a route anyone may call.
- **Only the team can connect**, and a token stops working the moment
  its person is taken off the team in `backend/auth/app.ts`, since
  every request checks.
- **Its failures take the API's one shape**, `{ error: { reason,
  message } }`: 401 `logged-out` with the `WWW-Authenticate` above, 503
  `unavailable` with a `Retry-After` when Infra's keys can't be fetched to
  check the token, so Claude tries again and keeps its connection, and
  413 `too-large` past a megabyte.

## The team's own test links

For every test or preview, give the human tester a direct site page with
`?tracking_exclude=1` (or `&tracking_exclude=1` before any # fragment).
Have the tester open that link first in their browser and wait for the
parameter to disappear (agents use authorized API operations through MCP
and never switch to a browser, public form, or session credentials, or
delegate that workaround). It grants no access. The site keeps
visits for audit but excludes this browser and its earlier visits under
the same visitor ID from visitor reports. The team cookie renews for
400 days on visits. Clearing cookies, expiry or a different browser may
require opening the link again. Never put it in an ad, a customer email
or a real prospect's link. It can hide that person's visits and ad
conversions. It does not prevent real submissions, messages or payments.

## The tools

| Tool          | What it does                                                                                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_routes` | The routes under `/api` a token of the person's can call, or those under `path`: each one's method, path, area and level, what it does, and the body and query it takes                 |
| `call_api`    | Calls one, as the person, with a query and a JSON body, and answers its status and JSON, or a supported file's text or image contents directly without returning a private storage link |

**A route is in the MCP the moment it says who may call it**, with
nothing to register. `list_routes` reads the API's routes as it runs.
A route that names its area (`permitted`) is listed to anyone whose role
reaches the area, one that's someone's own (`loggedIn`) to everyone on
the team, and `call_api` calls it. `inBrowser` is the way to keep a route
of the team's out, for what no token should do. Two tests hold this.
`backend/tests/routes.test.ts` fails a route that doesn't say who may
call it. `frontend/tests/headless.test.ts` fails a page that reaches the
data any other way than the API: an import from `database/`, a value
from `backend/` other than the typed client, or a TanStack server
function. So nothing a screen shows is out of Claude's reach.

**What a route says of itself is what `list_routes` shows under it**,
each on a line of its own, so Claude never guesses what a route takes:

```text
PATCH /api/files/:file_id (files: write)
  Renames a file, or moves it into a folder, or both.
  body: { name?: string, folder_id?: uuid | null }
```

- **What it does** is the route's `described("…")`, first among its
  handlers (`backend/described.ts`): a sentence or two on what it answers
  or changes, and anything its input's shape doesn't say, like what an
  empty body does. A route without one shows its line alone.
- **What it takes** is what its `validated("json", …)` and
  `validated("query", …)` check (`backend/failures.ts` records each
  schema), as one line of TypeScript-like types (`schema-text.ts`): `?`
  optional, a string's format by name (`uuid`, `email`, `date-time`),
  a union's options with `|`. It says the shape, not the checks, which a
  400's `issues` name. A schema with a title is shown by it below the
  top, so a large or recursive one stays short
  (`.meta({ title: "document, utilities/rich-text.ts" })`), and a field's
  `.describe("…")` follows it in parentheses. The path's parts aren't
  shown: the path names them.

So every route a feature adds is a tool already. Changing many rows at
once goes through a job (`backend/jobs/`): `GET /api/jobs`, then a dry
run with `POST /api/jobs/:name` (which previews without writing, though as
a `POST` it still needs `act` and `jobs: write`), and the run itself once
confirmed (or when the exact run is already authorized), which the MCP's
instructions tell Claude. A listed route alone never grants authority:
agents use the authority actually granted for the task, proceed without
adding another prompt for an already authorized action permitted directly
by the app, keep protections for sends, deletions, reaching customers, and
other consequential or unrequested changes, and ask only for any required
further authorization or app decision before following the same request. A
job that reaches people or costs more than the app's limit is refused with
a link to the page that approves it, and the instructions, and each route
that can answer one, tell Claude to always give the person that link and
never retry a pending request (`backend/jobs/README.md`, "Approval"). The
instructions and `403 browser-only` responses also distinguish personal
human decisions (approvals, personal security actions, `people_only`
settings, and business choices) from blocked routine authorized work:
before assuming a capability is missing, check broader `list_routes`
results and `GET /api/auth/session` (which reports `user`, effective
per-area `permissions`, and granted `scopes`); never switch to a browser,
public form, or session credentials for app operations or delegate that
workaround; if an authorized capability is still missing, report the
evidence and propose the smallest reusable API and MCP fix the first time,
keep the original request open, and resume it safely once verified, rather
than telling the person to operate the app themselves. A feature that
wants a tool of its own, with a name and a description Claude reads first,
adds it in `index.ts`'s `registerTools`, calling its route the same way.
