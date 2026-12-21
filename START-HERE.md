# Start here

This codebase is a starting point: a website, an API and a database, with
nothing of anyone's in it yet. This file is how it becomes a business's
own, in four steps, a file each in `workbench/setup/`. It's written for
Claude, which follows it with the person who owns the business.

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

**Claude: do the first step whose file is still there.** Read its file
whole before you start it. Each step ends with a check: once it passes,
delete that step's file and go on to the next. So what's left in
`workbench/setup/` is how far the setup has come, and a new session
starts where the last one stopped.

1. **`1-see-it.md`**: the app running on the owner's computer, with no
   accounts but Claude.
2. **`2-taste.md`**: three questions, and their name and color on it.
3. **`3-ship.md`**: GitHub, Railway and Superforge, then the app live, with
   the owner logged in to it.
4. **`4-make-it-theirs.md`**: the whole interview, the look, the team, and
   their first wants. Its last check deletes this file too.

The first three are one sitting, and end with the business's name online.
The fourth can be the same sitting or a later one: ask the owner.

**Across every step:**

- **Talk to the owner as `AGENTS.md`'s "Who you're working with" says**,
  once the first step has written it.
- **Ask in plain words, a few questions at a time**, and wait for the
  answers. Don't invent anything the business hasn't told you: when
  something isn't decided, choose a sensible default, say what you chose,
  and move on.
- **Say what the owner has to do before they do it**: which site, which
  button, and why. Do everything else yourself.
- **Never ask for a secret key, a token or a password in the chat.** The
  owner pastes each where it goes, in Railway's or GitHub's own pages.
- **Offer to drive their browser** whenever a step is theirs to do on a
  website, like Railway's settings, GitHub's secrets or their domain's DNS.
  Many owners have never seen these pages, and don't know where their
  domain is or which account it's in. With Claude in Chrome, Anthropic's
  extension, you work in the owner's own Chrome, where they're already
  logged in: find the right account and page, and click through it. The
  owner still logs in where a site asks, and types every password, code,
  card number and key themselves; you never do. Ask first, and match it to
  them: someone new to all this will want it, a developer won't. If this
  session can't reach their Chrome, say how to add it (the Claude
  extension from the Chrome Web Store, logged in to their Claude account,
  then a new session) or walk them through the page in plain words, a
  click at a time.
- **Use the waits.** Installs, checks and deploys take minutes: ask the
  next step's questions then.
