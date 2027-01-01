# Logging in

Who's logged in, and what they may do. There's no password: Superforge
Infra emails an address a code and a link, and says whose address it is
when either comes back (`backend/infra/README.md`, "Login", has Infra's
side: how long they work, its limits and its keys). The app keeps the
rest: its users, their sessions, and the one place that decides who a
request is from, `logged-in.ts`. **Only the team logs in**, as `app.ts`
lists them. `workbench/writing-code.md`, "The team and what each role may
do", has that rule, the roles and the areas; this guide has how it's
carried out.

The third argument to the other login handler is the verified method, `link` or `code`, never the proof itself.

## The routes

`routes.ts`, under `/api/auth`. Anyone may call all four, since they're
how someone comes to be logged in:

| Route                   | Who may call it                               | What it answers                                                                               |
| ----------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET /api/auth/session` | Anyone (`maybeLoggedIn`)                      | `{ user, permissions, scopes }`, each null for a visitor, with whatever `OTHERS.session` adds |
| `POST /api/auth/start`  | Anyone, with `{ email }`                      | `{ email, with_link, expires_at, development }` once the email is out, or a refusal           |
| `POST /api/auth/verify` | Anyone, with `{ email, code }` or `{ token }` | `{ user, permissions }` and the `session` cookie, or a refusal                                |
| `POST /api/auth/logout` | Anyone, with no body                          | `{ logged_out: true }`, with this browser's session ended and its cookie cleared              |

All four are in `ANYONE` (`backend/tests/routes.test.ts`), with why
each may be. The pages call them through `frontend/queries/auth.ts`, whose
`useSession()` is how a screen knows who's logged in. For someone who was,
or before the first answer, a check that fails for now is `unavailable`,
with a way to retry. An answer that nobody's logged in, or a 401 or a 403,
is `logged-out`, which ends access to the admin, and a check that fails
after it changes nothing.

## A login, from the page to the session

1. **The address.** The login page (`frontend/routes/login.tsx`, with
   `components/site/login-form.tsx`) posts `{ email }` to `/auth/start`.
   `login_start` (`utilities/schemas/auth.ts`) trims and lowercases it, so
   one person is one address however it's typed.
2. **Who may.** `mayLogIn` (`login.ts`) looks the address up in
   `context.var.access`, and only one the team doesn't have is asked of
   `OTHERS.mayLogIn` (below). Anyone else is refused here, before Infra is
   asked, so nothing is emailed to a stranger. Before either, each start
   is counted per network, 20 an hour (`countAttempt`,
   `rate-limits/count.ts`), so no one can walk a list of addresses to
   learn who's on the team.
3. **The email.** `context.var.infra.startLogin`, with the address, the
   visitor's IP address (`visitorIp`, from Railway's `X-Real-IP`), which
   Infra's limits count by, and `link_to`, this request's own origin with
   `/login`. A login asked for on a page of the admin, like one a job's
   approval link opened, sends that page as `to`, and the link carries it
   (`/login?to=<page>`), so the link lands where the code typed there would.
   Only a path of this app's own is taken (`own_path`), and `/login` checks
   it again before it follows it. Infra emails a six-digit code and a link
   to `/login#<token>` when that origin is one of the project's domains, or
   localhost. The route answers the address as Infra keeps it, whether
   the email holds a link, and when the two stop working.
   `development` is the code and the link themselves, for the page to
   show, in a dev server only (`import.meta.env.DEV`): a build answers
   null there whatever Infra said.
4. **The proof.** `/auth/verify` takes the code with its address, or the
   link's token, which the page takes from the link's fragment and posts
   only once the visitor presses "Finish logging in". So the token stays
   out of addresses and logs, and a mail scanner that opens the link
   spends nothing. Infra answers whose address it was. That press is the
   only one: the page then lands on the admin, or the page the link says
   (`?to=`, the one the login was asked for on, or a
   [login link for someone](#a-login-link-for-someone)'s).
   Someone logged in on this browser already who opens a link that was used
   or has run out lands there too, as who they are, since that's all they
   wanted of it (`landingAfterFailedLink`, `utilities/schemas/auth.ts`).
   Logged out, they're told, and the code they ask for next lands on the
   page the link named. Any other code typed on `/login` takes one of the
   team to the admin, and leaves whoever else the app lets in on the page,
   for the app's own login to draw (`landingAfterLogin`, beside it).
5. **The row and the session**, in one transaction (`logIn`, `login.ts`):
   the person's row is made to follow the list (`keepListed`, below),
   `logged_in_at` is set, and `startSession` ends the session this browser
   had, deletes their sessions that have run out, and inserts the new one.
   A row that has to come back, deactivated or with another address, has
   Infra end Claude's connections as it first (`clearConnections`), and
   the login is refused while Infra doesn't.
6. **The browser is the team's from then on.** The route sets the
   `visitor_team` cookie, for 400 days, and marks the team's every visit
   the browser made as a visitor before, under its `visitor` cookie's ID,
   so the site's analytics leave out what it does logged out as much as
   in (`backend/visits/README.md`, "The team's own"). A database that
   can't mark them is logged, never a login refused.
7. **The cookie.** `setSessionCookie`, then `OTHERS.logOut` for the token
   the browser held before, in case it was someone else's. `Logged in` is
   logged with who they are, from where and how (`with`: `code` or `link`),
   never with the code or the token, and the answer is the user, with the names and role the list gives them, and
   what that role may do in each area.

### What each refusal is

| Route         | Status | `reason`         | When                                                                    | Beside the message                             |
| ------------- | ------ | ---------------- | ----------------------------------------------------------------------- | ---------------------------------------------- |
| start, verify | 400    | `invalid`        | The body isn't an address, a six-digit code or a token                  | `issues`                                       |
| start         | 403    | `not-listed`     | The address isn't the team's, and nothing else lets it in               |                                                |
| start         | 429    | `too-many`       | 20 starts from one network in the hour, listed or not                   | `retry_after`, a `Retry-After` header          |
| start         | 429    | `rate-limited`   | One of Infra's limits                                                   | `retry_after`, `limit`, a `Retry-After` header |
| start         | 502    | `not-sent`       | The email didn't go out, and nothing was counted                        | `cause`, for the team                          |
| start, verify | 503    | `unavailable`    | Infra refused the key, didn't answer, or answered something else        | `cause`, for the team                          |
| verify        | 503    | `unavailable`    | Infra didn't end Claude's connections as a row coming back              | `cause`, for the team                          |
| verify        | 400    | `wrong-code`     | That isn't the code                                                     | `attempts_left`                                |
| verify        | 400    | `no-code`        | There's no code to try for that address                                 |                                                |
| verify        | 400    | `no-link`        | The link has run out or was used                                        |                                                |
| verify        | 400    | `link-cancelled` | Claude or the API token that made the link was ended before it was used |                                                |
| verify        | 403    | `not-listed`     | Infra said whose address it is, and the list doesn't have it now        |                                                |

**`cause` is why, in Infra's words or its package's**, for whoever can act
on it (`forTheTeam`, `routes.ts`): someone whose typed address the list
has, or anyone on a dev server. A visitor gets the plain message alone,
since the cause can name the app's keys and settings. A link's token names
no one until Infra says whose it is, so a link that fails tells only a dev
server. The second `not-listed` is `NO_ONE_ELSE`'s: an app that lets
someone else in answers whatever its own hook does there (below).

## A login link for someone

**One of the team can make another a login link, and text it to them**, so
they're logged in with no address to type and no code: Settings' Team has
"Login link" beside each person the viewer may make one for
(`frontend/components/dashboard/settings/login-link.tsx`), which shows it
once, to copy or share, and keeps nothing. It's `POST
/api/users/:slug/login-links` (`../users/routes.ts`), with `{ to }`, the
page it lands on, `/admin` unless it says, which answers `{ link,
expires_at }`. `makeLoginLink` (`login-links.ts`) asks Infra's
`/v1/login/links`, which emails nothing and answers the link:
`<origin>/login?to=<to>#<token>`.

1. **They open it.** The login page takes the token from the fragment and
   `to` from the query, clears both from the address bar, and asks them to
   finish, as it does for a login email's link.
2. **They press once.** "Finish logging in" posts the token to
   `/auth/verify`, and the session starts as for any login.
3. **They land on `to`**, logged in, with nothing between: the admin's
   page, or the admin.

**The press stays, and is the only one.** A link that logged in as the page
loaded would be spent by whatever opens it first: a mail scanner, or the
preview a messaging app makes of a link, which iMessage makes on the
sender's phone by loading the page, its script and all. The preview would
log itself in as them, and the link would be spent before they tapped it.
Nothing but a person presses a button, so the token is spent only by them.
It also keeps a link someone else made from logging a browser in without
its person knowing. The token rides in the fragment, which no browser sends
a server, so it's never in a request's address, Railway's logs or a
preview's fetch.

**`to` is only ever a page of the app's own** (`ownPath`,
`utilities/schemas/auth.ts`): a path on the same origin, with its query,
never `//elsewhere.com`, `/\elsewhere.com` or another site's address. It's
checked twice: by the route, which refuses anything else (400 `invalid`),
so the link holds what was asked for, and by the login page before it
follows it, so a link made by hand with somewhere else in its query lands
on the admin. A link is never an open redirect.

### Who may make one, and what's kept

- **Whoever may change the team** (`permitted("team")`, at `write` for a
  `POST`): the owner, as the template ships, since a member only reads the
  team. An app that gives a role of its own `team: "write"` lets it make
  links too.
- **Only for someone whose role does no more than theirs**, area by area
  (`covers`, `utilities/permissions/`), so a link never lets anyone act as
  more than they are: an owner makes one for anyone, and a role that isn't
  everything never makes one for an owner (403 `above-you`). For
  themselves too, to log in on another device. The person must be on the
  list as it is now (404 `not-listed` otherwise, someone taken off it
  included), and the link logs in their address as the list has it.
- **Claude and an API token may make one too**, as their person, with
  `act` (a token that may only read is refused 403 `read-only`), so
  someone can ask Claude to text a friend a link without logging in to
  the dashboard. The MCP's `list_routes` lists the route. The session such
  a link starts is tied to what made it ([A login link from Claude or a
token](#a-login-link-from-claude-or-a-token)).
- **Who made one, for whom and with what is logged; the link never is.**
  `Login link made`, with the maker's user ID, the slug it's for, `with`
  (`session`, `agent` or `token`) and, for a token's or Claude's,
  `made_through`, its ID; and `Logged in`, with `with: "link"` once it's
  used, and `made_through` for a session one of them started. The link is
  in the route's answer alone (`Cache-Control: no-store`, as every answer under
  `/api`), and the panel that asked for it shows it once and keeps nothing
  (`gcTime: 0`, `frontend/queries/users.ts`).
- **It works once, within a day** (Infra's rule): a day, since a text may
  be read later than a login email someone waits for. A newer login to the
  same address replaces it, whether a link or a login email, so making
  another ends the last, and so does the person asking for a code.
- **It's counted as a login message is**: Infra's limits hold it (five an
  hour to one inbox, a minute apart, and 20 an hour from the maker's
  network, which is the `ip` it's sent), 429 `rate-limited` past one with
  `retry_after`, and a secret key's is priced as a login email.
- **Whoever opens it is that person**, and the maker sees it, so the maker
  could open it themselves. They may already do all that person may, and
  the log says who made it, for whom, and when it was used: text it only
  to them.

| Status | `reason`             | When                                                                     | Beside the message        |
| ------ | -------------------- | ------------------------------------------------------------------------ | ------------------------- |
| 400    | `invalid`            | `to` isn't a page of the app's own, or the slug isn't one                | `issues`                  |
| 401    | `logged-out`         | No one's logged in                                                       |                           |
| 401    | `disconnected`       | Asked by a connection that's been ended                                  |                           |
| 403    | `not-permitted`      | Their role can't change the team                                         | `area`, `level`           |
| 403    | `read-only`          | Asked with a token that may only read                                    |                           |
| 403    | `email-login-needed` | Asked from a session a link Claude or a token made started               |                           |
| 403    | `above-you`          | The person's role can do more than theirs                                |                           |
| 404    | `not-listed`         | No one on the list has that slug                                         |                           |
| 429    | `rate-limited`       | One of Infra's limits                                                    | `retry_after`, `limit`    |
| 503    | `unavailable`        | Infra refused the key, didn't answer, or won't link to this app's origin | `cause`, in Infra's words |

### A login link from Claude or a token

A link is a whole browser's session, with neither a token's scopes nor
`inBrowser`'s limits. Left at that, a token that leaked, or Claude steered
by a page it read, could make a link, open it, and from that browser make
another API token or let another Claude in, and revoking the first would
leave the second. So a link one of them makes is tied to it:

- **It's kept until it's used** (`auth.login_links`): its token's
  SHA-256, the API token's or Claude's connection's ID (`made_through`)
  and whose it is (`made_by`), until Infra stops taking it. A link someone
  makes in a browser, and a login email's, has no row.
- **The session it starts is theirs too.** `/auth/verify` claims the row
  as the session starts, in the session's own transaction (`claimLink`,
  from `logIn`), and the session keeps `made_through` and `made_by`
  (`auth.sessions`).
- **It can't make a link, an API token or let Claude in**
  (`loggedInThemselves`, 403 `email-login-needed`), so what Claude or a
  token made never leads past one session. Everything else its person may
  do, it does. They log out and log in with their email, and the new
  session may: each screen that would have done one of them says so in
  place of the refusal, with a Log out button, and the page they're on
  then asks them to log in (`frontend/components/site/email-login-needed.tsx`).
- **Ending what made it ends it.** Revoking the token
  (`revokeApiToken`), ending Claude's connection on the account page, and
  taking the token's or the connection's person off the team
  (`endWaysIn`, `../users/sync.ts`) end the sessions its links started,
  whoever's they are, and cancel its links not used yet
  (`endWhatWasMadeThrough`, `endWhatWasMadeBy`), which `/auth/verify`
  then refuses, 400 `link-cancelled`. The links are cancelled before the
  sessions end, in one transaction, and a link's row is claimed in its
  session's, so one used meanwhile is either refused or its session
  ended.
- **A connection that's ended makes no more.** Its token works until it
  runs out, up to ten minutes later, so `makeLoginLink` keeps the link and
  then asks Infra whether the connection still stands (`stillConnected`).
  One that's ended is refused, 401 `disconnected`, and when Infra can't
  say, 503 `unavailable`, with the link cancelled either way.
- **Nothing else ends it early**: not the token running out, and not its
  maker logging out. A session a browser started, from a link made there
  or someone's own login, is ended only by itself, its person, or their
  being taken off the team, as it was.
- **Why one step, and not every step after it**: the session can't make a
  token, a link or a connection, so there's nothing past it to follow.
  Following every step instead would need to know which session allowed
  each of Claude's connections, and Infra keeps those, naming none to the
  app when one is allowed.

## The session and its cookie

**A session is a row in `auth.sessions`** (`sessions.ts`), keyed by the
SHA-256 of its token. The token is 32 random bytes (`randomToken`,
`tokens.ts`), which only the browser's cookie holds, so a row that leaks
logs no one in. Its `user_agent` is the browser as it described itself,
cut to 512 characters (`visitorBrowser`, `visitor.ts`), which the account
page shows back to its own person.

- **The cookie** is `session`: `HttpOnly`, `SameSite=Lax`, `Path=/`, for
  30 days, and `Secure` everywhere but plain http on this computer or a
  dev server (`secureCookie`, `logged-in.ts`). Behind Railway's proxy a
  request's own address says http, so the protocol alone can't decide it.
- **It lasts 30 days from when it was last renewed** (`SESSION_LIFETIME`).
  A request that comes through `loggedIn`, `permitted` or `maybeLoggedIn`
  renews a session last renewed over a day ago (`RENEW_EVERY`): the same
  token, 30 days again, and the cookie set again once the route has
  answered. So someone who comes back within 30 days never logs in again,
  and a session costs the table one write a day at most. Of the requests
  a page makes at once, one renews (`renewSession` says whether it did).
- **Outside `sessions.ts` a session goes by its ID**, the first 16
  characters of its token's hash (`sessionId`): enough to tell someone's
  sessions apart, and nothing a browser can log in with. The account's
  routes list and end them by it (`backend/account/routes.ts`).

What ends one:

| What happens                                   | What the code does                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/auth/logout`                        | Deletes the row (`endSession`) and clears the cookie                                                                      |
| The same browser logs in again                 | `startSession` deletes the one it had (`replacing`)                                                                       |
| Its person logs a browser out on their account | `endSessionById`, or `endOtherSessions` for every one but the one they're using                                           |
| 30 days pass without a request                 | Nothing deletes it then: `liveSession` stops finding it, and it goes at its person's next login, or with `prune-sessions` |
| Its person is taken off the list               | It stops counting at their next request (`currentSession`), and the next sync deletes it                                  |
| Its person is listed with another address      | It stops counting at their next request (`listedAs`), and the next sync, or the new address's login, deletes it           |
| Its person's row is deactivated, or deleted    | `liveSession` leaves out a deactivated person's, and a deleted row's sessions go with it (`on delete cascade`)            |

## The team, in code and in `users`

`app.ts`, the app's own, holds the list, `ACCESS`, with each role's grant,
which the owner's setup fills in, apart from the template's code so an update
never meets it. `access.ts`, the template's, has its shape and what reads
it: `listedByEmail` (by address, trimmed and lowercased, as
`addressOf` gives a listed person's), `listedBySlug`, `listedAs` (a row,
by its slug with its address), `roleOf` (a `member` when the role is left
out), `phoneOf` (their phone, in E.164, or null), `permissionsOf(access,
role)` and `problemsWith`, which refuses a list with a slug that isn't one,
a slug or an address listed twice, or a phone that isn't in E.164. Every route and
middleware reads it from `context.var.access`, never `ACCESS` itself, so a
test hands its own.

- **A logged-in person is a `TeamMember`** (`sessions.ts`): their row's
  `id`, `slug`, `email`, `name` and `created_at` (`TEAM_ROW_COLUMNS`),
  with the `name`, `first_name`, `last_name`, `role` and `phone` the list
  gives them (`listing()`), which the middleware adds on every request.
  `users` has no column for a role or a phone. So a name, a role or a
  phone changed in `app.ts` holds from the first request after the
  deploy, whatever the row says.
- **A phone is optional, and the template sends nothing to it.** It's
  someone's cell, in E.164 (`+15125550143`), for whoever wants the app to
  ring or text them: Settings' Team and their own account show it. A
  feature that calls or texts the team, like ringing the team on a call
  in, offering someone their own cell in a dialer, or texting the team a
  notification, reads it here, `context.var.user.phone` for whoever's
  logged in and `phoneOf()` for anyone listed (`context.var.access.team`),
  never a number of its own, so the team's phones change in one place.
- **A row is a slug with an address.** The slug is who someone is to the
  code, and never changes, so a new address changes their row rather than
  making another. But the address is what logs in, so a row whose address
  changes is treated as a row someone left: every way in the old address
  had ends, and the person at the new one logs in afresh, once. The code
  can't tell someone's own new address from someone new in their place,
  so it ends them either way, and someone new gets a slug of their own.
  An address is one active row's at a time (`users_email_index`, unique
  where `deactivated_at` is null), so a deactivated row keeps the one it
  had, and someone listed later may take it.
- **`keepListed`** (`../users/sync.ts`) makes one person's row follow the
  list, inside a transaction, found by their slug alone. Anyone else
  active with their address is set aside first: deactivated, with their
  sessions and API tokens ended. A row as listed has its name set; a row
  with no slug yet is made, and queues `user-added`, named for the user,
  in the same transaction, so `tell-team-of-new-member` runs once for them
  (`backend/workflows/README.md`, "The sample"). A row that has to come
  back, deactivated or with another address, takes the address listed,
  with its sessions and API tokens ended and `deactivated_at` cleared,
  only when it's in `cleared`: the rows Infra has said Claude has no
  connection as (`clearConnections`, from `comingBack`'s rows). Otherwise
  it stays set aside, and `keepListed` answers `not-cleared`.
- **`syncTeam`** does that for everyone listed, with Infra. It
  asks Infra to end Claude's connections as each row coming back, then, in
  one transaction, sets aside every active row the list doesn't have as
  it is (`listedAs`), so an address handed from one person to another, or
  two people swapping theirs, is free before it's taken; keeps each listed
  person; and deletes the sessions and the API tokens of every
  deactivated person. A row Infra didn't clear waits, set aside, for the
  next start or its person's login. It answers how many are listed, made,
  deactivated and waiting, and throws on a list with a mistake in it
  (`problemsWith`: a slug that isn't one, or a slug or an address listed
  twice), changing nothing. `syncAppTeam` runs it with `ACCESS`
  and the app's Infra once the Node server is listening
  (`source/node.ts`), and as a dev server first loads `source/server.ts`;
  never in the build's prerender or the tests, then ends Claude's
  connections as everyone deactivated (`endConnectionsOfGone`). It never
  rejects: it logs what it did (`The team follows auth/app.ts`), or that
  it failed (`The team didn't sync with auth/app.ts`), and the server goes
  on.
- **The list decides, not the sync.** The middleware counts someone only
  while the list has their row as it is, their slug with the row's
  address (`listedAs`), so the sync is what keeps the database telling the
  same story, not what keeps anyone out. A session, an API token or
  Claude's token stops counting at the deploy that takes someone off or
  gives their slug another address, before the server's start ends it. A
  list with a mistake still decides who logs in; `pnpm check` is what
  catches one (`../users/tests/sync.test.ts`, which also holds `ACCESS`
  to an owner who may do everything).
- **Taking someone off ends every way they were in, for good.** Their
  row stays, deactivated. Their sessions are deleted, and their API
  tokens with them, so a token never works again if they're listed again:
  they make new ones. Claude's tokens are Infra's, signed rather than kept
  here, so the app can't delete them: `endConnectionsOfGone` asks Infra to
  end every connection Claude has as someone deactivated
  (`endAgentConnections`), each time the server starts, so Claude can't
  refresh one, and what it holds runs out within minutes. Meanwhile the
  middleware refuses a token whose person is off the list or deactivated.
  If Infra doesn't answer, it's logged (`Claude's connections weren't
  ended`) and asked again at the next start. A row comes back, listed
  again or with another address, only once Infra has said Claude has no
  connection as it, so no connection someone allowed before outlives it.
  Claude's access token lasts ten minutes, and the app checks it rather
  than asking Infra, so one Claude already holds as that row can work
  until it runs out.

## The checks

Every route under `/api` takes one of the first three (`logged-in.ts`),
or is listed in `ANYONE`, which a test holds it to; "A route that needs
the user" in `workbench/writing-code.md` says which. Nothing else decides
who a request is from.

| Check                     | Lets through                                                                                 | Puts on `context.var`                                        | Refuses with                                                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `permitted(area, level?)` | Someone whose role reaches the level in the area; with a token, only as far as its scopes do | `user`, `session`, `logged_in_with`, `scopes`, `permissions` | 401 `logged-out`, 403 `not-permitted` with `area` and `level`, 403 `read-only`, 503 `unavailable` |
| `loggedIn`                | Anyone on the team                                                                           | The same five                                                | 401 `logged-out`, 403 `read-only`, 503 `unavailable`                                              |
| `maybeLoggedIn`           | Everyone                                                                                     | `user`, `permissions` and `scopes`, each null for a visitor  | 503 `unavailable`, for a token alone                                                              |
| `inBrowser`               | After one of the first two, only a browser's session                                         | Nothing                                                      | 403 `browser-only`                                                                                |
| `loggedInThemselves`      | After one of the first two, anything but a session a link Claude or a token made started     | Nothing                                                      | 403 `email-login-needed`                                                                          |

- **Who's asking is worked out the same way for all of them**
  (`whoIsAsking`). An `Authorization: Bearer` header comes first: a token
  that starts `api_` is an API token's, and any other is taken for
  Claude's. A request with a token is the token's whatever cookie it
  carries, so one with a bad token is nobody's, even beside a good cookie.
  Without the header, it's the `session` cookie.
- **`user`** is the `TeamMember`. **`session`** is `{ id, made_through }`:
  a browser's session's ID, or `agent` or `api-token` for a token, which
  no session's ID ever is, and the token's or connection's ID whose link
  started it, or null. **`logged_in_with`** is `session`, `agent` or
  `token`, and **`credential_id`** a token's request's Claude connection
  or API token ID, null for a browser's.
  **`scopes`** is what the request was let do: both `read` and `act` for a
  browser, and what a token was given.
- **`permitted` checks the person, then the token.** A `GET` or a `HEAD`
  needs `read` and anything else `write` (`levelFor`), unless the route
  says. A role that doesn't reach it is `not-permitted`, whatever asked.
  A token whose person's role does, but which wasn't given enough, is
  `read-only`. `permissions` is the role's for a browser, and for a token
  the lower of the role's and what it was given, area by area
  (`permissionsFor`). An operation that learns which area it needs only as
  it runs, like running a stopped job again (`backend/jobs/retry.ts`), makes
  the same check with `whyNotPermitted` (and `whyJobNotPermitted` for a
  job's extra `areas`), and its route answers it with `refuseNotPermitted`.
- **`loggedIn` holds a token to its scopes by the method alone**: with
  only `read`, a token makes `GET` and `HEAD` requests (`mayDo`). A token
  that names neither `read` nor `act` may do nothing: Claude's is refused
  as nobody's (`agentUser`), and any other gets `none` in every area.
- **Claude's token that can't be checked is 503 `unavailable`**, with a
  `Retry-After`, never 401: when Infra's public keys can't be fetched, it
  isn't the token's fault, and a 401 would tell Claude to drop a good
  connection. A bearer that isn't a JWT's three parts is nobody's before
  Infra is asked.
- **`maybeLoggedIn` refuses nothing, and holds a token to its scopes as
  `loggedIn` does**: a token with only `read`, sent with anything but a
  `GET` or a `HEAD`, is nobody's, so the route answers it as it answers a
  visitor, as recording a visit does, never as its person. It sets no
  `session` or `logged_in_with`; `scopes` is null for a visitor.
- **`inBrowser` is for what a token must never do**: see where someone is
  logged in or log a browser out, see Claude's connections, end one or
  allow Claude in, and make, list or revoke API tokens. So a token that
  leaks can't make itself another, or lock anyone out.
  For an app that lets the team send a contact a message, use the same
  permission on the send route for browsers, MCP and API requests. A
  token needs `act` and its owner's write access to that area. Keep the
  recipient and delivery checks in the shared operation. A route that
  saves a draft should never deliver it.
- **`loggedInThemselves` is for what makes a way in**: making a login
  link, making an API token and allowing Claude in. Its own check is the
  session's `made_through`, so it passes a token, which `inBrowser` or the
  route's scopes hold, and refuses a browser whose session a link Claude
  or a token made started ([A login link from Claude or a
token](#a-login-link-from-claude-or-a-token)).
- **`requirementOf(handler)`** answers a `permitted` middleware's area
  and level. The test that every route says who may call it reads it, and
  so does the MCP's `list_routes`.

## A token in a cookie's place

Two kinds, each acting as one of the team, each sent as
`Authorization: Bearer`:

- **Claude's** (`agents.ts`) is an access token Infra signed when someone
  allowed Claude in on the Allow page (`backend/mcp/README.md`).
  `infra.checkAgentToken` checks it with Infra's public keys: signed by
  Infra, for this origin and for `/admin/mcp`. It answers the user's ID,
  the scopes and the connection's ID. `agentUser` then finds that user's
  row, not deactivated, and their slug on the list with the row's address
  (`listedAs`). A token Infra signed whose person fails that is logged,
  with the connection's ID (`Agent token for someone not on the team`).
- **An API token** (`api-tokens.ts`) is one a person made on their account
  page for a script: `api_`, then 43 letters and digits. Its row in
  `auth.api_tokens` keeps its SHA-256, its last four characters
  (`preview`), its name, its scopes, and when it runs out, if it does: 30,
  90 or 365 days (`API_TOKEN_LIFETIMES`, `utilities/schemas/api-tokens.ts`),
  or never. `makeApiToken` answers the token itself, and nothing shows it
  again. `apiTokenUser` refuses one that isn't shaped like a token before
  it costs a query, then one that has run out, or whose person is
  deactivated, off the list or listed with another address, and notes
  `last_used_at`, at most once a minute. Revoking deletes the row, and
  ends the sessions the login links it made started. A token
  that has run out stays listed until it's revoked, so a script that
  stopped working says why. Its routes are the account's
  (`backend/account/routes.ts`), each behind `inBrowser`.

**Each is narrowed three ways.** By its person's role, which it never
passes. By its scopes: `read` reads every area the role reads, and `act`
changes what the role may change. And by `inBrowser`, which no scope gets
past. `workbench/writing-code.md`, "The team and what each role may do",
has the rule.

## Someone besides the team

`others.ts` and `app.ts` are the one place for a second kind of person to
log in, like a customer or a member. `OTHERS` (`app.ts`, the app's own
file) is `NO_ONE_ELSE` as the template ships: no other address may start,
a verified address that isn't the team's is refused 403 `not-listed`, the
session's answer gains nothing, and logging out ends nothing more. An app
names its own there, made with `otherLogins({ … })`, from the feature that
keeps those people.

**The team always comes first**: an address the list has logs in as one of
the team, and only one it doesn't have is asked of these four:

| Hook                       | Asked                                                                                                                        | It answers                                                                                                                 |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `mayLogIn(context, email)` | By `/auth/start`, of an address the team doesn't have, before Infra is asked                                                 | Whether Infra may email it                                                                                                 |
| `logIn(context, email)`    | By `/auth/verify`, once Infra has said whose the address is and the list doesn't have it                                     | The route's whole answer: it starts their session, sets the cookie (`setSessionCookie`), and says who they are, or refuses |
| `session(context)`         | By every `GET /auth/session`                                                                                                 | What's spread into the answer beside `user` and `permissions`, like `{ customer }`, or nobody                              |
| `logOut(context, token)`   | By `/auth/logout`, with the cookie's token, and by `/auth/verify` once one of the team is in, with the token the browser had | Nothing: it ends the session behind the token, if it's one of theirs                                                       |

- **They share the login page, the code and the link Infra emails, and
  the `session` cookie**, whose token is looked for among the team's
  sessions first.
- **`otherLogins` keeps what each hook answers in its type**, so the
  typed client knows what `/auth/verify` and `/auth/session` can answer.
- **What stays the team's alone**: `logIn`, `auth.sessions`, `loggedIn`,
  `permitted`, `inBrowser`, both kinds of token and the account's routes.
  `maybeLoggedIn` answers `user: null` for one of them. Their sessions
  are in a table of their feature's own, and a route of theirs takes a
  check of that feature's own, which reads the same cookie
  (`sessionToken`) and tells the routes' test it says who may call
  (`appSaysWhoMayCall`, `backend/tests/support/app.ts`).
- **Nothing ends a team member's session when someone else logs in over
  it**: `logIn` answers `not-listed` before it starts anything. The hook's
  cookie replaces the browser's, and the team's row stays until it runs
  out, unless the hook ends it (`endSession`).

## The `prune-sessions` job

`jobs.ts` is the template's example of a job (`backend/jobs/README.md`),
listed in `backend/jobs/index.ts`. A login deletes its own person's
sessions that have run out, so what's left are those of people who never
came back, rows no request accepts. Its dry run counts them
(`countExpiredSessions`), and its run deletes them 500 at a time
(`deleteExpiredSessions`), a step each, `delete-batch-<n>`, until a batch
comes back short, and answers `{ deleted }`. Nothing runs it on a
schedule: someone starts it with `POST /api/jobs/prune-sessions`, after
its dry run.

## In a test

- **`testApi()` starts with no one on the team**, whatever `ACCESS` lists,
  each role with what this app gives it (`backend/tests/support/api.ts`).
  `testApi({ access })` hands a team, with its own `roles` to test one.
- **`logInAs(api, email, role)`** (`backend/tests/support/login.ts`) lists
  the address first, unless it's listed, as an `owner` unless it says
  (`ada@example.com` is Ada Example, slug `ada`), then logs it in through
  `/auth/start` and `/auth/verify` with the stand-in's code. It answers
  the user's `id` and the `cookie` header to send:
  `client.api.users.$get({}, { headers: { cookie } })`.
- **`api.team` is the list the API reads**, so
  `api.team.splice(0)` takes everyone off it between two
  requests, as `tests/routes.test.ts` here does.
- **A token**: an API token made through `client.api.account.tokens.$post`
  with the cookie, as `tests/api-tokens.test.ts` does, or Claude's from
  `standInAgentToken` (`backend/infra`), as
  `backend/agents/tests/agents.test.ts` does.
- **A check by itself**: a Hono app of the test's own, with `database` and
  `access` set on its context and a route behind the check.
- **Time**: every comparison is against the database's clock, so a test
  moves a row's `expires_at` with `fromNow` rather than faking the
  server's. `vi.stubEnv("DEV", false)` makes the routes answer as a build
  does.

## In this folder

- `routes.ts`: the four routes.
- `login.ts`: `mayLogIn` and `logIn`.
- `login-links.ts`: `makeLoginLink`, a login link for someone on the team,
  which `../users/routes.ts` answers, and `auth.login_links`, a link
  Claude or a token made: `claimLink` as it's used, and
  `endWhatWasMadeThrough` and `endWhatWasMadeBy`, which end what such
  links started.
- `sessions.ts`: the sessions' operations, with `TeamRow` and
  `TeamMember`.
- `logged-in.ts`: the cookie and the checks.
- `app.ts`: the app's own: `ACCESS`, the team and what each role may do,
  which the owner's setup sets, and `OTHERS`, whoever else logs in.
- `access.ts`: the template's: what the team and a role are, and the
  checks on the list (`listedAs`, `problemsWith`, …). A role's name, and a
  role of the app's own, are in `utilities/permissions/` (`ROLE_NAMES`,
  `APP_ROLES`).
- `agents.ts` and `api-tokens.ts`: the two kinds of token.
- `others.ts`: what's asked of whoever else logs in.
- `jobs.ts`: `prune-sessions`.
- `tokens.ts`: `randomToken`, `randomCharacters` and `sha256`.
- `visitor.ts`: what's read of a request: `visitorIp`, `visitorBrowser`,
  `visitorUserAgent` and `appOrigin`, which the analytics and the
  comments read too.

## Decisions left open

- **Whether someone is told a link was made for them**, by the app or an
  email of Infra's, beyond the log. Nothing tells them today.
- **A login link for whoever else logs in** (`OTHERS`), like a customer
  sent straight to their portal: the login page lands them on `to` already,
  but only the team has a route that makes one, and an app's own would say
  who may make one for whom.

- **A session renews for good** with the same token, while it's used
  within 30 days: there's no longest life past which someone logs in
  again.
- **An owner can't see or end another person's** sessions, API tokens or
  Claude's connections, short of taking them off the list in
  `app.ts` and deploying, which ends every one of them.
- **Whether `/auth/start` says an address isn't on the team.** It does
  (403 `not-listed`, which the login page shows in the same words), counted
  per network so a list can't be walked. Answering every well-formed
  address alike, and emailing only the team, would keep membership
  private at the cost of a stranger never learning why no email came.
