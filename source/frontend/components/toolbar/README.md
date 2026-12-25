# Toolbar

A small toolbar on every page, for the business's own people, the team
listed in `backend/auth/app.ts`: when
they spot something that should change, they click it, say what, and
get back to work. It goes to Superforge Infra as a comment, and Claude
fixes what's filed later: when someone asks it to work through them, or
on a schedule. The business's own people are the app's quality control,
without stopping to fix things as they go.

**Only on a computer with a mouse** (`(hover: hover) and (pointer:
fine)`): picking an element by touch is fiddly, and on a phone the
toolbar covers too much. Nobody else sees it: a visitor, a phone or a
tablet, and the prerender, which draws every page for a visitor, get
nothing, and `/api/comments` refuses anyone who isn't logged in, which
only the team can be (`loggedIn`).

**Only where Infra keeps what's filed.** Before it shows, the toolbar
asks the server where a comment would go (`GET /api/comments/board`,
`backend/comments/board.ts`): the board of the project the server's key
is for, on Infra, or nowhere, and why. So there's no toolbar on a dev
server with no test key, whose stand-in only logs a comment, nor with a
key Infra refuses, like a revoked test key, nor in a build with no
secret key, nor while Infra isn't answering. The server asks Infra once
which project its key is for, and again a minute after a failure. The
page asks once (`commentBoardQuery`, `queries/comments.ts`), so the
toolbar never goes from under a comment being written, and the next page
loaded asks again. A failed login check hides the toolbar and pauses
picking. It brings back a draft only if the same person with the same
access returns in that page.

## How it works

1. **Comment** turns on comment mode.
   The pointer becomes a crosshair, and the element under it is outlined
   as a browser's inspector outlines it, with its tag and size. A part
   of an icon counts as the whole icon.
2. **A click picks the element** instead of doing what it would: a
   link doesn't go, a button doesn't act, and the visitors' script
   doesn't count it (`picker.tsx` stops the press on the window, before
   the page's own listeners hear it). The toolbar's own buttons work as usual.
3. **The comment box** opens beside it (`composer.tsx`). Clicking
   another element moves the comment there, keeping what's written.
   **Save**, or **⌘↵**, posts it to the app's own `POST /api/comments`
   (`backend/comments/routes.ts`), which sends it on to Infra with the
   key and who's logged in (`backend/infra/README.md`, "Comments").
   While the toolbar says **Saving…**, it keeps the element and text
   together. Clicks on the page, Escape and a second Save have no effect
   until the request finishes.
   Once saved, comment mode ends and the toolbar names the note on the
   app's board, copied with **Copy name** checked: **Copied Atomic
   Wraps #6** (below).
4. **Escape**, which the Comment button shows while comment mode is
   on, closes the box and goes back to picking; again, it ends comment
   mode.

Clicking the **ⓘ** opens a note on what the toolbar is for and where
comments go, toward the middle of the window; a click elsewhere, or
Escape, closes it.

A comment that didn't save keeps what was written, and says why: logged
out, or Infra not answering.

## Copying the note's name

Each comment becomes a note on the app's board, numbered there, and
**its name is the app's project name on Infra, then its number**, like
"Atomic Wraps #6", since numbers repeat across boards. It's how whoever
filed it hands it to Claude Code: "Take Atomic Wraps #6". Infra answers
it as it keeps the comment, and `/api/comments` passes it back (`item`,
with its `number` and `name`).

**Copy name**, in the comment box, copies it as it's filed. It's checked
unless someone unchecked it in this browser, which keeps that in
localStorage, a convenience, so a browser that won't keep it starts
checked again (`copy.ts`). After a save:

- **Checked**, and copied: the toolbar says **Copied Atomic Wraps #6**
  for a few seconds.
- **Checked**, and the browser refused: it says **Saved Atomic Wraps #6**
  with a **Copy** button, a click of its own, for ten seconds.
- **Unchecked**: it says **Saved Atomic Wraps #6** for ten seconds, to be
  read off.

The name is known only once the server answers, after the click that
saved it, and **Safari lets a page write the clipboard only inside a
click**. So the copy starts in the click, or the ⌘↵ that saves it,
before anything is awaited: a `ClipboardItem` whose text is a promise
that settles with the name, which Safari and Chrome wait on. Where that's
refused, or there's no `ClipboardItem`, the name is written as text once
it's known, as Chrome and Firefox allow after a click, and failing that,
the toolbar offers Copy. A save that failed copies nothing.

## Moving it

The toolbar starts at the middle of the bottom. Its **handle**, the grip
on its left, drags it anywhere, and let go, it glides to the nearest of
five pins: the middle of the bottom, or a corner (`pins.ts`). The arrow
keys on the handle move it a pin at a time. Each browser keeps where it
was put, in localStorage, read back through zod, so a browser that won't
keep it starts at the bottom again. Each pin is a place in CSS
(`placement.ts`), so it stays put as the window resizes, and the comment
box keeps clear of whichever edge it's on.

## What a comment carries

| Field      | What                                                                                                                                                                                                                                                |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `body`     | What was written, at most 5,000 characters                                                                                                                                                                                                          |
| `path`     | The page's path, without its query or fragment                                                                                                                                                                                                      |
| `query`    | The page's query, which says which record was open (`?contact=…`), but its parameters that carry a credential, or null; [below](#the-pages-query)                                                                                                   |
| `title`    | The page's title                                                                                                                                                                                                                                    |
| `element`  | `selector`, a CSS selector from the body (or from an id someone wrote) that finds the element again; `tag`; `text`, what it shows or its label; `classes`, its `class`, which an agent can search the code for; and `box`, where it was on the page |
| `viewport` | The window's size                                                                                                                                                                                                                                   |

The server adds the user's ID, their first name, which the board shows
beside the note, and their browser's `User-Agent`. Infra keeps no app's
users, so never their email.

### The page's query

A comment keeps the page's query, so whoever reads it on the board, an
agent above all, opens the same record: `/admin/contacts?contact=…`, a
tab, a filter, a search, a page of a list. It's every parameter as the
address has it, in its order, from any page, but those that carry a
credential, which `pageQuery` (`utilities/schemas/comments.ts`) leaves out:

- **By its name**: a parameter named `c`, a Skylevel link's
  `?c=<contact method>`, which says whose link it was, or one with any of
  these words in its name, split at `_`, `-` and a capital: `token`,
  `code`, `key`, `secret`, `password`, `passcode`, `pwd`, `pin`, `otp`,
  `session`, `sig`, `signature`, `nonce`, `jwt`, `auth`, `authorization`,
  `credential`, `credentials`, `ticket`. So `access_token`, `apiKey`,
  `oobCode` and `X-Amz-Signature` go, and `author` stays.
- **By its value**: a JWT, or a value of 32 letters, digits, `-` and `_`
  or more that mixes capitals, lowercase letters and digits, as a random
  token does, like an API token (`api_…`). An ID, like a UUID, keeps to
  one case, and stays.

What's left is kept only as an address says it, at most 2,048
characters; a query longer than that, or with a space, a `#` or a
character a browser escapes, is left out, and the comment keeps its path
as before. The fragment is never sent: a login link's token is there
(`/login#<token>`). The server takes the query through `pageQuery` again
before it sends it on, so nothing a page sends gets a credential to Infra.

### The element's selector

The selector skips Tailwind's classes, which say nothing about which
element it is, and React's and Base UI's own ids, which change between
renders. It names each step by its tag, its `data-track` and which of its
kind it is, so naming an element with `data-track` makes its comments
easier to place.

## What's never sent

The element's text follows the visitors' rules
(`frontend/visitors/README.md`): nothing shaped like an email address,
no query in an address, and **no text at all from a form's field or from
inside `data-private`**, like the dashboard, which shows people's names.
A comment there still carries the element's selector, classes and box.

The page's address goes without its fragment, and its query without any
parameter that carries a credential ([above](#the-pages-query)). Unlike a
visitor's event, a comment keeps the rest of the query: only the team
files one, onto their own board.

## In this folder

- `toolbar.tsx`: the toolbar, which the root route draws on every page,
  where Infra keeps what's filed, and what it's doing: idle, picking or
  writing.
- `pins.ts`: where it can be pinned, the nearest pin to where it's let go
  and where an arrow key moves it, and keeping the pin in localStorage.
- `placement.ts`: dragging it by its handle, and the glide to its pin.
- `picker.tsx`: picking an element, the outline round it, and where it is
  as the page scrolls.
- `composer.tsx`: the comment box, with Copy name, and saving through
  `queries/comments.ts`.
- `copy.ts`: copying the note's name as it's filed, Copy's copy, and
  keeping Copy name unchecked in localStorage.
- `element.ts`: what the page says about the element picked, read off it.
- `describe.ts`: what the comment says about it, from that, without the
  page.

`describe.ts` and `pins.ts` don't touch the page, so their tests run in
Node (`tests/`), as `copy.ts`'s do, with a clipboard of their own.

The outline's color is the `--highlight` token (`styles.css`), apart from
the business's colors so it shows on any of them. The toolbar and the
comment box are marked `data-toolbar`, which picking leaves alone, and
`data-untracked`, which the visitors' script doesn't count.
