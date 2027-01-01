# The admin

Everything behind login is drawn from this folder: the admin, `/admin`,
the business's own dashboard, for the team listed in code
(`backend/auth/app.ts`). This is how a screen is built in it: the frame
it sits in, what the template's own screens are, what stands in front of
them, the steps that add a section, and the pieces already made.

A screen is three things: a route file under `routes/admin/`, which reads
the address and runs the queries; its components here, in a folder of its
own once there are a few; and its queries in `frontend/queries/`.

## The frame

`DashboardFrame` (`shell.tsx`) is drawn by `routes/admin/route.tsx`, never
by a screen. A screen is what goes in its `<main>`.

- **On a computer** (768 pixels and wider), a sidebar 15rem wide: the
  business's mark, the sections in their groups, each group under its
  name, and at its foot who's logged in, with the gear beside them.
- **On a phone** (narrower than 768 pixels), no bar across the top, since
  every screen draws its own heading, and tabs along the bottom
  (`phone.tsx`): the sections marked `phone`, the first four in the
  sidebar's order, each its icon over its name, or the shorter one it
  has for its tab (`tab_name`), then **More**, a sheet with the
  business's mark, every section in its groups, and who's logged in with
  the gear. More looks current when the address is none of the tabs'. The
  Overview is the first tab while fewer than four are marked. **When no
  section someone sees is marked**, the tabs are the first three, so every
  dashboard has some on a phone (`phoneTabs`).
  The open Galaxy Fold, about 880 pixels wide, has the sidebar.
- **A screen can have a phone's bottom edge**: `useHidePhoneTabs(true)`
  (`phone.tsx`) hides the tabs while it's drawn, as `Panes` does for its
  detail, so a bar of the screen's own, like a reply box under a
  conversation, sits at the bottom. Something keeps it above an iPhone's
  home indicator, by `env(safe-area-inset-bottom)`, as the tabs keep
  themselves: in `Panes`' detail, the detail does, so a bar in it doesn't
  pad by the inset too, or it pads twice; a screen of its own that hides
  the tabs pads its bar.
- **The page reaches a phone's edges** (`viewport-fit=cover`,
  `routes/__root.tsx`), so every `env(safe-area-inset-*)` has its value:
  the home indicator's at the bottom, and, held sideways, the notch's on
  the left or right, where an iPhone has the sidebar. The sidebar grows by
  the notch's inset, `<main>` pads by the right one (and the left one
  where there's no sidebar), and the frame by the top one. Whatever else sits on an edge keeps out of them, with the
  safe-area classes in `styles.css` ("Safe areas"), like `px-safe-4`.
- **`<main>` is measured**: the screen's part of the window, beside the
  sidebar and inside the notch's insets. `Panes` splits by its width, not
  the window's (`split:`, below), since on a sideways iPhone or an upright
  iPad the sidebar leaves it too little for two. It's never a container:
  a container query with no name, like `@md:`, measures the nearest
  container, so in a part with none of its own it would lay out by the
  whole screen.
- **Who's logged in** is their initials, their name and their role
  (`roleName`, `words.ts`), and opens `/admin/account`. **The gear**
  opens `/admin/settings`, for a role that may read some part of it
  (`settingsShownTo`, `settings/screen.tsx`). On a phone, both are under
  More.
- **The frame is the window's height and never scrolls.** A screen
  scrolls itself, so its outermost element is `Screen` (`layout.tsx`),
  or `Panes`, whose two halves each scroll. Nothing in it makes the page
  taller either: the frame is `relative overflow-clip`, so what's
  absolutely positioned, like `sr-only` words, can't fall below the
  window. A box a screen scrolls of its own, like a list's, is
  `relative overflow-y-auto`, as `Screen`'s and `Panes`'s are, so what's
  absolutely positioned in it scrolls with it.
- **A newer version, once one's out**, is a strip across the top of
  `<main>`, above the screen (`new-version.tsx`): "A new version of the
  app is out." and Reload. It shows once an answer from the API names a
  newer build than the page's (`frontend/new-version.ts`), which happens
  to a tab left open across a deploy, and stays until the page loads
  again. On a computer it's as tall as the sidebar's head, so the two line
  up. Until someone reloads, moving to another screen loads the new
  version by itself.
- **The sections scroll in a box of their own** (`SectionsBox`,
  `sections-box.tsx`), in the sidebar and under More, since an app with
  many has more than fit a laptop's screen. As a screen opens, the box
  scrolls just far enough to show its section, and its bottom edge fades
  while there's more below. Moving about inside one section leaves it
  where it was scrolled.

**The sections** are a `Navigation`: groups, each with its sections, each
section its address (`to`), its `name`, its `icon` from `lucide-react`,
its `area`, and two marks: `phone: true` for one of a phone's tabs, and
`home: true` for the one the admin opens on.

- **A group for the pages people rarely need** says `collapsed: true`
  beside its name: `{ group: "More tools", collapsed: true, sections }`. It
  shows only its name until someone clicks it, in the sidebar and under
  More. It opens by itself while someone's on one of its pages and closes
  as they leave, and the palette finds its pages like any other. A group
  with no name can't be opened by it, so it's drawn open.
- **`keywords`** are other words the palette finds a section by, which
  aren't shown: what it was called before it was renamed, or something on
  it that its name doesn't say, like `["Stripe"]` on Payments.
- **`ADMIN_NAVIGATION`** (`navigation.ts`) is the Overview, in a group of its
  own with no name, then this app's own groups, `APP_NAVIGATION`
  (`app.ts`): none, as the template ships.
- **Where `/admin` opens** is the Overview, unless one of the app's own
  sections in `APP_NAVIGATION` says `home: true`, the first if several
  do: then `routes/admin/index.tsx` sends `/admin` to it (`ADMIN_HOME`,
  `navigation.ts`), in the history's place, so Back skips it, and the
  Overview leaves the sidebar, a phone's tabs and the palette, since
  nothing reaches it any more. Mark a
  section everyone on the team may read, or one with no `area`: a role
  that can't opens the admin on `NotPermitted`.
- **`phone: true`** marks the few sections this business's team opens
  most on a phone, four at most: past four, a marked section is only under
  More. Mark what's used standing up, between jobs, and leave what's read
  at a desk to More.
- **`tab_name`** is a shorter name only a section's tab on a phone shows,
  like "Chats" for a section named Conversations. The sidebar, More and the
  screen keep its `name`, and the palette finds it by either. Five tabs
  leave each name 64 pixels on a phone 320 wide, some ten letters, and a
  longer one is cut short, so give its section one. A section whose name
  fits needs none.
- **Choose a phone's tabs once you know the business.** Until then the
  Overview is the first (`phone: "if-room"`, its own mark). Then find out
  which pages the team opens first and most through the day, and mark
  those. The Overview gives up its place by itself: it's the first tab
  beside up to three marked sections, and with four marked the bar is
  theirs. If the team starts its day on another page, mark that one `home`
  as well, which takes the Overview out of the bar and the sidebar. Look
  at the choice again whenever a page is added that the team will live in.
- **A section's `area`** is the permission area its routes name
  (`utilities/permissions/`). `shownTo` leaves a section out of the
  sidebar for a role that can't read its area, and a group with none
  left. `adminSectionAt` finds the section an address is in, and
  `routes/admin/route.tsx` draws `NotPermitted` in the screen's place for
  a role that can't read it. A section with no `area`, like the Overview,
  shows to everyone on the team.
- **Settings and the account aren't sections.** They're the gear and the
  name at the sidebar's foot.

## The palette

**⌘K (Ctrl+K off a Mac) opens the palette from anywhere in the admin**,
typing in a field included, unless another dialog is open: one box that
searches everything there is, as a list that narrows with each key. The
box at the top of the sidebar opens it too, and on a phone, which has no
sidebar, Search beside a screen's title (`ScreenHeader`'s and
`ListHeader`'s), where it fills the screen above the keyboard, with Cancel.
It's in `palette/`, mounted by `routes/admin/route.tsx` around the frame.

- **What it lists**, in this order: the app's own groups (`palette/app.ts`),
  then the template's **Go to**, the sections someone's role may read,
  each found by its name, its `keywords`, its group's name and its
  `tab_name`, and Settings, then, once something's typed, **Settings**, each
  part of it someone's role may read, by its name and its `also_called`,
  then **Results**, what the app's search finds, then what the
  app's own **searches** find on the server, then **You**, their account
  and Log out (`palette/template.ts`). A screen
  has no keys of its own: the palette is the one shortcut, and its name is
  the rest of the way.
- **Matching** is by the starts of words (`palette/match.ts`): each word
  typed starts one of an item's, its title's or its `keywords`', so "log o"
  finds Log out, and "ove" never finds Remove. The best match goes first in
  its group; the groups keep their order. An item the server found is
  listed whatever the words, in the server's order.
- **The keys**: arrows move, Enter opens, Escape closes and puts the focus
  back where it was. What can't be taken back with Back, like logging out,
  has a `confirm`: Enter turns the row into its question ("Log out?") and a
  second Enter does it; moving off it or typing puts it back. An async
  `run` keeps the palette open until it succeeds, and stays open with the
  failure and Retry if it doesn't.
- **A search** is asked once typing pauses for 150 ms
  (`palette/searches.ts`), never for each key, through TanStack Query, keyed
  by what was asked. Its answer for the same words with letters added or
  taken away stays while the next is on its way; an answer for other words
  never shows, however late it arrives. The groups that go `after` wait
  until every search has answered for what's typed, so results arriving
  never push them down, and Enter never picks Log out while a result is on
  its way.
- **Results** (`palette/results.tsx`) is `GET /api/search`
  (`backend/search/`), from the second character typed: every kind of
  record someone's role may read, the template's and the app's own, in one
  list, the best first, twelve at most. A row is the result's title, what
  it is ("File", "Text from them") with the words around the match, what
  matched drawn in the row's own color (`palette/snippet.tsx`), and when
  it happened, and it opens the result's `path`. A result with no `path`,
  one the admin has no page for, isn't listed. A kind's icon is the
  template's or the app's own, `APP_KIND_ICONS` in `palette/app.ts`, and
  a magnifying glass for a kind with none. A new kind of the app's own
  needs nothing here but its icon: once its table is registered as a kind
  on the server, Results finds it.
- **It's `data-private`**: it's drawn in a portal, outside the admin's
  `data-private`, and lists people's names, so it carries its own. Each row
  is counted by its `track` (`palette-screen`, a result by its kind,
  `palette-result-file`, never a name or what it says), and what's
  chosen as `palette-chose`, by its `track`, whether by a click or Enter.

**An app adds to it in `palette/app.ts`**: its kinds' icons
(`APP_KIND_ICONS`), and `useAppPalette()`, a hook the palette calls while
it's open, so a group can come from a query and an
item can navigate or run a mutation. It answers `groups` and `searches`
(`palette/items.ts`):

- **A group** is a `key`, a `heading` and its `items`, listed before the
  results unless it says `place: "after"` (for what changes something),
  and while nothing is typed only, with `untilTyped: true` (like what was
  opened lately, which the searches find themselves once something is), or
  only once something is, with `onceTyped: true` (like Settings' parts,
  which would crowd the list before).
- **An item** is an `id`, a `title`, `keywords` it's found by too, an
  `icon` or a `picture` (like someone's initials), a `detail` line under
  it (like a result's matching words), a `meta` at its end (like a date),
  its `track`, and either an `href`, an address in the app it opens, or
  `run`, what it does, with a `confirm` for what Back can't undo.
- **A search** is a `key`, a `heading`, `find(query, signal)`, which asks
  the API and answers items (pass `signal` on, so a search typing has
  moved past is let go), asked what's typed from its first word with a
  space after its last kept, which says that word is finished (trim it for
  a search that doesn't read it), the `shortest` query it's asked (1 unless it
  says), and `about`, a line under an empty list on what it searches. Keep
  the list stable, a constant, rather than made on each render. A record
  the app keeps is found by Results once its kind is registered, so a
  search of its own is for what isn't a record of the app's, like another
  service's.

## The template's screens

- **The Overview**, `/admin` (`routes/admin/index.tsx`, `overview.tsx`),
  where the admin opens unless a section is marked `home`, for everyone
  on the team: the business at a glance, as this app lists it
  (`APP_OVERVIEW`, `overview/app.ts`; "The Overview", below). While it
  lists nothing, as the template ships, it says how to build a page
  instead (`BuildOnOverview`, `overview/building.tsx`).
- **Settings**, `/admin/settings` (`routes/admin/settings.tsx`,
  `settings/`): what the app runs on, one part open at a time ("Settings",
  below). A role that reads none of it has no gear, and Settings draws
  `NotPermitted`.
- **Your account**, `/admin/account` (`routes/admin/account.tsx`,
  `account.tsx`), everyone's own: who they're listed as, what their role
  lets them do, the browsers they're logged in on, notifications in this
  browser (`notifications.tsx`, `frontend/notifications/`), the apps
  they've let in (`connections.tsx`) and their API tokens (`api-tokens.tsx`).
  The admin asks once on each device to turn notifications on, when the
  app's settings say to (`notifications-prompt.tsx`).
- **A job to approve**, `/admin/approve/<id>`
  (`routes/admin/approve.$request_id.tsx`, `approve.tsx`): what one job
  someone asked for would do, worked out as the page opens, with Approve and
  Decline (`backend/jobs/README.md`, "Approval"). It's in no menu: the link
  whoever asked was given opens it.

## Settings

**One part is open at a time, each at an address of its own**:
`/admin/settings?part=<key>`, so Back, a refresh and a link someone sends
all find it. On a computer the parts are a slim list in their groups,
beside the one that's open, the first until one's chosen, and the one open
is a white box in the list, like a row open in any other. In a narrow
window or on a phone, the list is the screen, each part with how it stands
under its name, then the part is, with the way back (`Panes`' `slim`).

| Group         | The template's parts                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------- |
| People        | **Team** (`team`): who logs in and what each role can do (`settings/team.tsx`)                                   |
| Your business | None: this app's own go here unless they say                                                                     |
| This app      | **Preferences** (`preferences`): the live settings, the approval limit for jobs among them (`settings/live.tsx`) |
| Add pages     | **Build a new page** (`build`): the prompts that build one (`overview/building.tsx`)                             |

- **Dollar amounts in Preferences** accept a period for decimals and
  commas between groups of thousands, as in `$1,200.50`. With `5,00`,
  the editor keeps the text for correction and sends no change. Any other
  number is digits alone, like `90` or `0.5`, and `1,000` is kept for
  correction too.
- **A role sees only the parts whose area it may read**, and a group with
  none left isn't drawn. With one part to read, there's no list: it's the
  screen (`PartAlone`). Leaving a part out of the list protects nothing:
  its routes name the same area, and refuse
  (`backend/tests/settings-parts.test.ts`).
- **An address never opens another part in its place** (`openedBy`,
  `settings/parts.ts`). For a part the role can't read, it says so by the
  part's name (`CannotSee`), and for one there isn't, that nothing is
  there. The list stays beside it.
- **The palette finds each part** by its name and by `also_called`, once
  something's typed.

**This app's own parts go in `APP_SETTINGS_PARTS`** (`app.ts`):

```tsx
export const APP_SETTINGS_PARTS: readonly SettingsPart[] = [
    {
        key: "booking-hours",
        area: "bookings",
        Line: BookingHoursLine,
        Part: BookingHours
    }
]
```

- **`key`, `area` and `Part` are all it needs.** `key` is lowercase words
  joined by hyphens, which nothing else in Settings has. It's the address,
  and its words are the name, "Booking hours", unless `name` says another.
  `area` is the one its routes name. It's listed under "Your business"
  unless `group` says another of `SETTINGS_GROUPS`.
- **`Part`** is a component with no props, which asks the API for what it
  shows and draws a `PartSection` (`settings/part.tsx`): its `title`, the
  name it's listed by, a `note` on what it's for, what acts on it
  (`actions`), and it. What follows in the same part is a `Section`
  (`layout.tsx`), as Team's roles are. Both lay out by the detail's width
  (`@md:`), never the window's. A part that draws a `Section` alone still
  works: its title is smaller, and for a role that reads no other part it's
  under "Settings".
- **`Line`** says how the part stands in a few words, "3 people", for the
  list where it's the screen. It may ask the API, and answers `null` until
  it knows. It never says a key, a token or anything a role that reads the
  part couldn't.
- **`also_called`** is what else the palette finds it by, like what it was
  called before.
- **`rows`** is for a part whose rows are linked to, by their ids: with
  `rows: "page-"`, an address that ends in `#page-orders` and names no part
  opens this one. The browser goes to the row if it's drawn as the part
  opens; one that waits for the API scrolls to it itself, once it has it.

**The team is listed in code, so Settings changes no one.** It lists
everyone `auth/app.ts` has listed, owners first, and those taken off last,
and what each role may do in each area (`RoleLevels`, `permissions.tsx`),
each by its title (`utilities/permissions/app-titles.ts`) or its key.
Add someone, for a role that may write
the `team` area, the owner's as the template ships, writes the prompt
that has Claude Code list them, in a pull request (`prompt.tsx`), which
can be copied once it has their name and email. The same role has "Login
link" beside each person whose role does no more than its own
(`settings/login-link.tsx`): a link to text them, which logs them in
with one press and lands on the section of the admin it was made for,
shown once (`backend/auth/README.md`, "A login link for someone"). Beside
someone taken off, it has "Bring back" (`settings/bring-back.tsx`): the
prompt that lists them again as git's history has them, with the slug they
had, so they come back as the same person (`backend/users/sync.ts`).

**Build a new page** (`BuildNewPage`) writes the prompt
for a section of the business's own from what it keeps track of, and
suggests sections for what the app already has with no screen yet, the
team's files and the workflows' runs, each gone once a section in the
sidebar shows its area or there's a page at its address, in the sidebar or
not, and the site's visits on the Overview, gone once the Overview shows
anything. It's in Settings, for a role that may read
`settings`, so it's still found once the Overview shows the business.

## The Overview

**The Overview is the business at a glance**: the few numbers someone
would ask for first thing, then what needs them today, each a link to the
screen it's from. It's never a second copy of a screen, and nothing is
edited there but what one press settles, like ticking a task.

**Keep it up to date**, unless another page is marked `home`, which
leaves this app no Overview ("The sections", above). Whenever you add or
change something the business runs on, a section, a kind of record, a
number the owner watches, check the Overview in the same change:

- **Should it show this?** A number, if the team would want it without
  opening the page. A part, if some of it needs someone today. Most
  sections need neither.
- **Does what's there still fit?** Change what a change made wrong, and
  take out what the business doesn't run on, or what the team never acts
  on. About five numbers and four parts is a page; more is a report.

**What it shows is `APP_OVERVIEW`** (`overview/app.ts`), the app's own,
which no update from the template changes: `numbers`, the strip across the
top, and the parts, `main` and the narrower `side`, two columns on a
computer and one on a phone, `main` first. The order there is the order on
the page. Each has a `key`, its component and the `area` its routes name,
so a role that can't read it never asks for it, and the rest closes up
with no gap. The API still decides: `permitted("<area>")` on its routes. A
number only some may see, inside a screen others may read, has an area of
its own.

```tsx
export const APP_OVERVIEW: Overview = {
    numbers: [{ key: "jobs", area: "jobs", Tile: JobsToday }],
    main: [{ key: "jobs", area: "jobs", Part: TodaysJobs }],
    side: []
}
```

- **A number** is a component that asks the API and draws a `NumberTile`
  (`overview/parts.tsx`): its `name`, its `value`, `undefined` until it's
  known, a `note` of a few words ("2 late"), `failed` when it couldn't be
  loaded, the `link` it opens and its `track`. `wide: true` in the list
  gives one with longer words under it more room. What it opens shows the
  same number, counted the same way.
- **A part** is a component that draws a `Section` (`layout.tsx`) whose
  title is a `PartTitle`, linking to its screen. Under it, a few rows on a
  `card`, clipped to its corners (`cn(card, "divide-y overflow-hidden")`),
  then a `MoreLink` when there are more ("3 more in Bookings"). It
  draws its own loading, its own failure (`CouldNotLoad`), so one that
  can't load leaves the rest standing, and when there's nothing, an
  `EmptyCard` saying what comes next or what would show there.
- **Each number and part asks for itself**, through the same query its
  screen or its neighbor uses where there is one, so a number and the list
  under it never disagree. Name its query under the kinds of change that
  touch it (`frontend/live/README.md`), and it refreshes as things happen.

## In front of a screen

`routes/admin/route.tsx` decides what's drawn before any screen is, at the
address that was opened. Nobody is sent elsewhere, so logging in lands
them where they meant to go.

| Who opens it                                  | Sees                                             | From        |
| --------------------------------------------- | ------------------------------------------------ | ----------- |
| Anyone, while the session is asked for        | `DashboardLoading`, the frame's shape in gray    | `gate.tsx`  |
| Someone logged out                            | `DashboardLogin`, the login form under a heading | `gate.tsx`  |
| Anyone whose login can't be checked just now  | `RetrySession`, in a `Notice`                    | `route.tsx` |
| A role that can't read the section            | `NotPermitted`, in the frame                     | `shell.tsx` |
| One of the team, at an address that's no page | `AdminNotFound`, in the frame                    | `shell.tsx` |

- **All of it is a courtesy.** The API decides who may see what, whatever
  a page shows: `permitted` on every route of the business's
  (`backend/auth/logged-in.ts`).
- **The admin is wrapped in `data-private`**, so the pages' script never
  keeps the text of what's clicked inside it (`frontend/visitors/README.md`).
- **A screen reads who's logged in with `useSession()`**
  (`frontend/queries/auth.ts`), and is drawn only for `logged-in`.
- **A check that fails keeps what's being edited.** `route.tsx` shows Retry,
  and `SessionContent` (`components/site/session.tsx`) hides the frame, its
  edits in memory and its effects stopped. It opens again for the same
  person with the same access. A login that has run out, a refusal, or a
  change of person or of what they may do discards the screen and its
  drafts. Someone still logging in keeps the login form, and the code
  they're typing in it.
- **A screen hidden by a failed check loses its queries after five
  minutes**, TanStack Query's `gcTime`, so an editor drawn only once a
  query has data goes with them, with its draft, or a login link that's
  shown only once. Hold what's typed above the query's loading state, as
  Add someone does, or keep the last rows in an `Activity`, hidden until
  the query has answered again, as `settings/team.tsx` and
  `settings/live.tsx` do. Keep them only while it's loading or
  `unavailable`: a refusal takes them out.
- **A button that writes** shows only to a role that may:
  `allows(session.permissions, "team", "write")`, as Add someone does.

## Adding a section

1. **Its routes under `/api` first**, in a feature of `backend/`, each
   naming its area with `permitted("<area>")`
   (`workbench/writing-code.md`, "Headless" and "The team and what each
   role may do"). A new area goes in `utilities/permissions/app.ts`, and
   a role has it once `roles` gives it one.
2. **Its queries**, a file in `frontend/queries/` named for that area of
   the API: `queryOptions` through the typed client, or `mutationOptions`
   for a change. An answer that isn't the one it wants throws
   `FailedRequest(await readFailure(response))`. Its types come from the
   client (`InferResponseType`), never written out. A mutation's
   `onSuccess` invalidates what it changed.
3. **Its route file**, `routes/admin/<name>.tsx`:
   `createFileRoute("/admin/<name>")` with `validateSearch`, a zod object
   in which every parameter ends `.optional().catch(undefined)`, so a
   mangled address falls back to the screen's defaults; a `head` whose
   title is `<Name> · Admin`; and a component that reads the search, runs
   the queries and hands them on. It needs no `ssr: false` and no line in
   `vite.config.ts`: `route.tsx` and the prerender's filter cover
   everything under `/admin`.
4. **`pnpm dev` once**, which writes the route into
   `frontend/routeTree.gen.ts`. Until then a `Link` to it doesn't
   typecheck. Commit that file with the route.
5. **Its components**, here, in a folder of its own once there are a few,
   laid out with `layout.tsx`'s pieces ("A screen's layout", below), and
   every button, link, menu's item and tab named ("Every click has a
   name", below). Draw with the shared pieces below before making a new
   one.
6. **Its place in the sidebar**: a group in `APP_NAVIGATION` (`app.ts`),
   or a line in one, in a `collapsed` group if it's rarely needed, with the
   same `area` its routes name. That one line
   hides it from a role that can't read the area, and draws
   `NotPermitted` if they open it anyway. With `phone: true`, it's one of
   a phone's tabs, four at most across the app; and with `home: true`,
   the admin opens on it, for a team whose day starts there. Say in the
   PR which tabs a phone has and why, when this changes them.
7. **The Overview**, unless a section is marked `home`: whether it should
   show a number or a part for this, and whether what it shows still fits
   ("The Overview", above).
8. **Look at it**: `pnpm dev`, with `pnpm database:seed` for rows to show,
   at a phone's width and a computer's, in light and dark
   (`workbench/designing.md`), logged in as the owner and as the member.
   On a phone, the tabs, More, and a detail with the tabs hidden.

## A screen's layout

Every screen is drawn with `layout.tsx`'s pieces, so each has the same
width, padding, spacing, headings and surfaces as the rest, and none
writes its own.

```tsx
;<Screen width="wide">
    <ScreenHeader
        title="Bookings"
        description="Every booking in the last 30 days."
        actions={
            <Button data-track="bookings-new" onClick={book}>
                New booking
            </Button>
        }
    />
    <Parts busy={bookings.isPlaceholderData}>
        <Section title="This week" note="Soonest first.">
            <ul className={cn(card, "divide-y")}>{rows}</ul>
        </Section>
        <Section title="Cancelled">
            <EmptyCard>Nothing cancelled in the last 30 days.</EmptyCard>
        </Section>
    </Parts>
</Screen>
```

| Piece          | What it is                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Screen`       | A screen alone in the frame: it scrolls, centers its column, pads it, and keeps its children one gap apart. `width` is `page` (48rem, the default) for a column to read, a form or settings, or `wide` (72rem) for a report's tiles, tables and charts                                                                                                                                                                                   |
| `ScreenColumn` | The same column without the scroll, for what scrolls already, like the detail beside a list in `Panes`. It's a container: what's in it lays itself out by its width (`@md:`, `@2xl:`), never the window's, since beside a list it's far narrower than the window                                                                                                                                                                         |
| `ScreenHeader` | The screen's title, its one `h1`, with a line under it (`description`), what acts on the whole screen or says how it stands at its right, level with the title (`actions`), and what moves between its views under them (`children`, like tabs)                                                                                                                                                                                          |
| `ListHeader`   | The head of the list in `Panes`, above its rows: the screen's `h1`, smaller beside the detail, a line on what's in it, what acts on it (`actions`, like Add) and under them `children`, like a search box. Beside the detail its title is level with the business's mark at the sidebar's head on every list, and with nothing under it the two heads are as tall. The detail is a `ScreenColumn` whose `ScreenHeader` takes `level={2}` |
| `Section`      | A part of the screen: its `h2`, a line on what it shows or how it's counted (`note`), what acts on it (`actions`) and it                                                                                                                                                                                                                                                                                                                 |
| `Parts`        | Several parts that go together, kept the screen's gap apart, dimmed and marked busy while what replaces them loads (`busy`)                                                                                                                                                                                                                                                                                                              |
| `Card`, `card` | The one surface a part draws on, with one corner, border and background. `card` is its classes, for a `ul`, a `dl` or a `table`'s box: `cn(card, "divide-y")`. `padded` for anything but rows                                                                                                                                                                                                                                            |
| `EmptyCard`    | A list with nothing in it yet: the card it would be on, and a line on what would fill it                                                                                                                                                                                                                                                                                                                                                 |
| `Skeleton`     | What's loading, in its shape: a card's corner unless it's given a line's (`rounded-md`)                                                                                                                                                                                                                                                                                                                                                  |

- **The screen spaces its parts, never a part itself.** `Screen` keeps its
  children one gap apart, `gap-10`, so a part has no margin of its own. A
  wrapper round several parts that isn't `Parts`, like a `div` that dims a
  report while the next range loads, stops that gap at it, and the parts
  inside it touch: wrap them in `Parts`.
- **Inside a part, tighter**: a heading and its note `gap-1`, the head and
  what's under it `gap-4`, so the space between parts is always larger
  than the space inside one.
- **Every box a part draws is on the card.** A box with a border and no
  background shows the page through it, beside the cards round it, and a
  card's classes by hand drift to another corner. A box that means another
  background names it (`bg-muted` for something set apart, `bg-background`
  for a field inset in a card, `bg-transparent` for an outline that shows
  what it's on). Never a card inside a card.
- **One title and one kind of heading.** The screen's title is
  `ScreenHeader`'s, and each part's heading `Section`'s. A heading inside a
  part, like a form's on its card, is an `h3`, with `sectionHeading` or
  `font-medium text-sm`.
- **`primary` means chosen, and a `primary` button adds**
  (`workbench/designing.md`, "Start from the business", which has the few
  that are quieter): the one chosen of a few is filled or underlined in
  `primary`, and what adds something is the filled `Button`, `size="sm"`
  in a `ListHeader` or a `Section`.
- **Nothing covers or cuts off the keyboard's outline.** A row or a button
  has it around it (`focus-visible:outline-2 focus-visible:outline-ring`),
  and `styles.css` puts whatever has it over what's beside it, so a list has
  nothing to do. Inside (`focus-visible:-outline-offset-2`) is for what
  touches a card's edge or scrolls sideways, like a card's rows.

**`tests/layout.test.ts` holds every screen to this.** Every `.tsx` file
under this folder or `routes/admin/` but `layout.tsx` itself, the
template's and the app's own alike, fails it when it writes a screen's
column by hand (`mx-auto` with a `max-w-*`), a box with a border and no
background, a card's classes by hand, an `h1`, or an `h2` that isn't
`sectionHeading`, whether it imports `layout.tsx` or not: a screen drawn
by hand fails the day it's written, not the day it moves onto the pieces.
A line the rules shouldn't hold to says why, on it or in the three lines
above it, as the sidebar's group names do in `shell.tsx`, the way in
before the frame does in `gate.tsx`, and the notifications' prompt over
the screen in `notifications-prompt.tsx`:

```tsx
// layout-exception: a group's name in the sidebar, not a part of a screen
```

## The words are for whoever runs the business

A screen says what it is, what they can do there and what to do next,
short and plain, and nothing only a developer could use: no file, no folder,
no name from the code. If a sentence makes sense only to a developer, it
goes, rather than being put more simply. What only the code can change is a
prompt to copy (`prompt.tsx`), and a file's name belongs in the prompt, if
one is needed at all.

**`tests/plain-words.test.ts` holds every screen to no file and no
folder.** Every `.ts` and `.tsx` file of the dashboards fails it when its
words have a file's name in them, like `auth/app.ts`, or a folder of the
code's, like `components/forms/`. Comments, imports, an `Error`'s message
and anything named a prompt, but for a component, aren't read. Words that
need one say why, on their line or in the three above it:
`plain-words-exception: <why>`.

## A list beside the one chosen

Most sections are this: a list on the left, and the one chosen from it on
the right.

- **The address is the state.** `?order=<id>` is the chosen one, and a
  filter is a search parameter too, each typed by `validateSearch`.
  Nothing about what's chosen is in `useState`, so Back, a refresh and a
  shared link keep it.
- **`Panes`** (`shell.tsx`) takes `list`, `detail` and `chosen`. From
  `md`, where the sidebar is, once `<main>` is 46rem wide, both show side
  by side, the list 22rem wide and the detail at least 24rem: a computer's
  window from about 976 pixels, and an iPad held sideways. Otherwise one
  shows: the list, until `chosen` is true, then the detail, with
  `BackToList` at its top, and on a phone without the tabs along the
  bottom (`useHidePhoneTabs`). That's a phone, an iPad mini upright, which
  has the tabs however wide it is, and a phone held sideways or an upright
  iPad, which have the sidebar and too little room beside it.
- **`slim`** is for a list that's only names, a handful that seldom change,
  like Settings' parts: the list is 13rem wide, and the detail, a page of
  its own at each address, opens at its top. Without it, the detail keeps
  how far down it was scrolled from one row to the next, as the router
  does for a box inside the page (`scrollToTopSelectors`, `router.tsx`).
  Going back finds either where it was.
- **`split:` is where it splits**, a variant in `styles.css`: `md` and
  `<main>`'s width, which the frame measures against `SPLIT_REM` and marks
  on `<main>` as `data-split`. A detail lays itself out by its own width,
  `@md:` and the like inside its `ScreenColumn`, never `md:`, the
  window's, which says nothing of how much of it the detail has. What
  changes with whether the list is beside it, like `BackToList`, which is
  `split:hidden`, takes `split:`, and code that does, like a detail that
  moves in differently, asks `usePanesSplit()`, the same measure
  (`tests/panes.test.ts`).
- **Two things are called chosen.** What the right side draws, and the
  list marks, is the one the address names, or the list's first while the
  panes split, so that side is never empty:
  `const shown = order ?? (split ? orders[0]?.id : undefined)`, with
  `split` from `usePanesSplit()`. Where the list is alone, as on a phone,
  nothing is open until the address names it, so no row is marked. What
  `Panes` is told is whether the address names one, so a phone opens on
  the list.
- **A row is a `Link` to the same screen**, with the chosen one in its
  `search`, keeping the filter. The chosen row has `aria-current`, which
  its look hangs on.
- **The detail** is given only the id, with `key={id}` from the route, so
  it starts over for each one. It runs its own query and draws a skeleton
  in its shape while it loads, a line for a 404 (`failureOf`), and
  `CouldNotLoad` for anything else.

## The shared pieces

| File              | What it's for                                                                                                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `layout.tsx`      | How a screen is laid out: `Screen`, `ScreenColumn`, `ScreenHeader`, `Section`, `Parts`, `Card` and `card`, `EmptyCard`, `Skeleton`, and the class `sectionHeading` ("A screen's layout", above)                                                                                                                                  |
| `shell.tsx`       | The frame, `Navigation`, `shownTo`, `homeOf`, `Panes`, `BackToList`, `usePanesSplit` and `SPLIT_REM`, `NotPermitted` and `CannotSee`, the same for a part of a screen, `AdminNotFound`, `ListLoading`, `CouldNotLoad`, the class `textButton`, and `SinglePane`, a screen written before `layout.tsx`'s `Screen`, which it draws |
| `new-version.tsx` | `NewVersion`, the strip the frame draws over the screen once a newer build of the app is out ("The frame", above)                                                                                                                                                                                                                |
| `palette/`        | The palette (above): `PaletteProvider`, `PaletteBox` and `PaletteButton` (`palette.tsx`), what it lists (`items.ts`, `template.ts`, and the app's own, `app.ts`), how it matches (`match.ts`), its searches (`searches.ts`), its keys (`keys.ts`) and a phone's keyboard (`keyboard.ts`)                                         |
| `overview/`       | The Overview (`overview.tsx` draws it): this app's own numbers and parts (`app.ts`), what they're drawn with (`parts.tsx`: `NumberTile`, `PartTitle`, `MoreLink`) and how to build a page (`building.tsx`)                                                                                                                       |
| `phone.tsx`       | The frame on a phone: `PhoneTabs`, the tabs and More, `phoneTabs`, which sections are tabs, and `useHidePhoneTabs`, for a screen with a bottom edge of its own                                                                                                                                                                   |
| `navigation.ts`   | The admin's sections, `ADMIN_NAVIGATION`, the Overview's and then this app's own, `ADMIN_HOME`, where it opens, and `adminSectionAt`, the section an address is in                                                                                                                                                               |
| `settings/`       | Settings (above): the screen and the template's parts (`screen.tsx`), what a part is and which an address opens (`parts.ts`), what a part draws itself with (`part.tsx`: `PartSection`), and each of the template's, `team.tsx` with `login-link.tsx` and `bring-back.tsx`, and `live.tsx`                                       |
| `app.ts`          | This app's own sections (`APP_NAVIGATION`) and parts of Settings (`APP_SETTINGS_PARTS`), which no update from the template changes                                                                                                                                                                                               |
| `gate.tsx`        | What stands in front of the frame (above)                                                                                                                                                                                                                                                                                        |
| `prompt.tsx`      | A change only the code can make, for Claude Code: `CopyPrompt`, a button that copies one, `PromptChip`, a prompt in quotes that copies itself, and `Step`                                                                                                                                                                        |
| `marks.tsx`       | `RoleMark`, a role as a small mark, and `useNow()`, which draws a screen again every 15 seconds so "4 min ago" stays true                                                                                                                                                                                                        |
| `words.ts`        | How the dashboard says a time (`since`, `day`, `fullDay`, `moment`), a browser (`describeBrowser`) and a role (`ROLE_NAMES`, from `utilities/permissions/`, and `roleName`), and a key as its words (`nameOfKey`)                                                                                                                |
| `permissions.tsx` | What a role may do, area by area: `AreaLevels` for one, `RoleLevels` for every role, side by side where there's room and area by area where there isn't                                                                                                                                                                          |

- **`words.ts`** is where a screen gets its words, never a
  `toLocaleString` of its own. **A new role's name** goes in `APP_ROLES`
  (`utilities/permissions/app.ts`), which `ROLE_NAMES`, the one list every
  screen names a role from, takes after the template's.

## Every click has a name

**Every button, link, menu's item, tab, switch and checkbox on the
dashboards carries a `data-track`, `<screen>-<action>` in kebab case**,
like `settings-team-add` or `contacts-add-tag`: the screen's word, then
what the click does. The pages' script counts a click by it
(`frontend/visitors/README.md`), and inside `data-private` it keeps no
text, so without a name every button on the admin is only `button`, and
nothing that counts clicks can tell Send from Redraft.

```tsx
;<Button data-track="needs-send" onClick={send}>
    Send
</Button>
```

- **`tests/naming.test.ts` holds every file to it**: each `.tsx` under
  this folder and under every folder of `routes/` whose `route.tsx` wraps
  its pages in `data-private`, the admin's and an app's own alike. A
  button, a `Link`, a menu's item, a trigger, a tab, a switch, a checkbox,
  anything with a clickable `role`, and any element with an `onClick` has
  a `data-track`, and a name written out keeps to `<screen>-<action>`. It
  fails listing each one that doesn't, by its line.
- **A trigger drawn as a button** (`render={<Button />}`) is named on
  either, once.
- **A component that draws a button from its props** takes a required
  `track: string` and passes it on, `data-track={track}`, as `CopyPrompt`
  and `PromptChip` (`prompt.tsx`) do, so TypeScript holds every use of it
  to a name. A name worked out in code, like a section's
  (`track.ts`'s `navTrack`, `nav-admin-settings`) or a choice's
  (`` `${track}-${option.key}` ``), is taken as it is.
- **A name says what was pressed, never who or what it was pressed on**:
  the screen's path already says where, and a contact's name or an
  order's number in a name would put it in the analytics.
- **A clickable the rule shouldn't hold to** says why, on its line or in
  the three above: `naming-exception: <why>`.
- **The primitives' own close buttons** are named already:
  `dialog-close` and `sheet-close` (`components/primitives/`).

## Before it's done

A screen changes what a person sees, so `PRODUCT.md`, `DESIGN.md` and
`workbench/designing.md` apply to it as they do to a page, and it's laid
out with `layout.tsx`'s pieces ("A screen's layout"). Every state is
drawn: loading as the screen's shape, never a spinner, a failure with a
way to try again, and an empty one that says what would fill it.
