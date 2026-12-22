# Superforge Foundation

Your business, in one codebase: a website, an API and a database in one
repository, deployed on Railway, made to be changed with Claude.
<!-- template-only -->

**New here? Start on [superforge.studio](https://superforge.studio).**
Its dashboard gives you one prompt to paste into Claude's Code tab, in a
new, empty folder. Claude downloads this template, runs it on your
computer, puts your business's name on it, then sets up your accounts and
puts it online, following [START-HERE.md](START-HERE.md).

**Your copy is private, and it's your business's.** It will list your
team's names and login addresses in its code, so it never belongs in a
public repository, or in a fork of this one: Claude makes a private
repository for it under your own GitHub account. If a developer or an
agency is building it for you, the repository is your business's, and
they're invited to it: the license has the business hold its own copy
([License](#license)).
<!-- /template-only -->

## What's in it

| Part          | What                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| Website       | TanStack Start, React and Tailwind, pages prerendered, shadcn's components on Base UI                |
| API           | Hono under `/api`, called through a typed client and TanStack Query                                  |
| Database      | Postgres with Drizzle, migrations checked by squawk and an upgrade test                              |
| Workflow      | DBOS, for background work that picks up where it stopped, in the same Postgres                       |
| Login         | A code or a link by email, sent by Superforge Infra, for your team; the users and sessions are yours |
| Admin         | Behind login: your team's dashboard to build, with the team in Settings, each as their role allows   |
| Analytics     | What visitors view and click, kept in your own database, asking first if you choose                  |
| Notifications | On your team's phones and computers, through each browser's own push service, the app installable    |
| Tests         | Vitest on a real Postgres, a database of each test's own                                             |
| Deploys       | Railway, as code (`.railway/railway.ts`), from each merge to `main` once CI passes                   |

```
source/
  frontend/      the website: routes, components, queries, styles
  backend/       the Hono API under /api, a folder per feature, and its workflows on DBOS
  database/      Postgres through Drizzle: the schema, migrations, this checkout's own Postgres
  utilities/     what both sides share: primitives/, zod schemas/ and permissions/
  server.ts      Start's server entry: /api to Hono, everything else to Start
  node.ts        the Node server Railway runs: the build's files, then server.ts
public/          static files, like the favicon, the app's icons and its service worker
workbench/       docs and scripts for working on the repo
.railway/        the Railway project, as code
.superforge/     which template this came from, its release, and its Infra project
```

## Develop

```bash
pnpm install
pnpm dev            # http://localhost:3000, on this checkout's own Postgres
pnpm database:seed  # sample rows in it, to try things on
pnpm format && pnpm typecheck   # before a commit or a push; the full check, `pnpm check`, runs only on CI
```

There's nothing to set up besides `pnpm install` (Node 22 and pnpm 10): no
Docker and no credentials. `pnpm dev` and the tests run a Postgres of the
checkout's own, from npm (`workbench/writing-code.md`, "Local
development"), and logging in at `/login` shows its code on the page
rather than emailing it. After `pnpm database:seed`, log in as the
team's owner, the first `source/backend/auth/app.ts` lists
(`ada@example.com` as the template ships), to see the whole admin at
`/admin`: the Overview, which says how to add sections of your own until
you list what it shows, and Settings.

Deploys run on Railway when a PR merges to `main`. Setting Railway up is a
one-time job for each copy
([workbench/commit-and-deploy.md](workbench/commit-and-deploy.md),
"Setting up Railway").

Claude, Codex and any other agent (and humans): start with [AGENTS.md](AGENTS.md).

## Superforge Infra

Login runs on Superforge Infra, Superforge's hosted service, which the app
calls through the `@superforge/infra` package. It receives the team's
login addresses (to email each login's code and link), the comments the
toolbar files, and Claude's logins to the app's MCP. Everything else, the
users, their sessions, the data and the analytics, stays in the app's own
database. A dev server needs none of it, though without a test key it has
no toolbar, since nothing would keep the comments; production needs a project on
superforge.studio, where Infra's price and terms are
([workbench/commit-and-deploy.md](workbench/commit-and-deploy.md),
"Setting up Railway").

## Updates

The template this codebase came from keeps improving, in releases tagged
on [its repository](https://github.com/superforge-studio/foundation/tags),
and `.superforge/superforge.json` says which one this codebase is on. To
take the latest, ask Claude to update from the template. It follows
[workbench/updating.md](workbench/updating.md): it says what's coming and
anything it needs from you, then opens a PR with the update and merges it
once its checks pass. One whose database change could lose or rewrite
your data, or that needs something from you first, waits for your go.

## License

Foundation is free for a business to build its own software on. Make
your copy in a repository of your own, change it and build on it, and
what you add is yours: run it, and sell what it does. A developer or an
agency you hire may work on your copy for you. Nobody may build on
Foundation for someone else from a copy of their own, or sell, give
away or publish it, or anything made from it, as a template, starter kit
or boilerplate. Keep the line in your pages' source that credits
Superforge. The full terms are in [LICENSE](LICENSE), and what came from
others, under its own licenses, is in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
<!-- template-only -->

## This template

This repository is Superforge Foundation (`foundation`), at
<https://github.com/superforge-studio/foundation>. A new copy starts as
its download, and takes out what only the template has as its setup
starts (`workbench/scripts/strip-template.sh`, from
`.superforge/template-only`): this section, the paragraphs under the
title, the release notes and `CHANGELOG.md`, `SECURITY.md` and
Dependabot's version updates. Its releases before 0.33.0 were published
under the MIT license, and stay under it; every release since is under
[LICENSE](LICENSE).

**Found a problem?** A bug or a wrong step in the template is an issue on
its repository. A security vulnerability is reported privately, never in
an issue: [SECURITY.md](SECURITY.md) says how.

**Releases: every PR to this template is a release of its own, and
bumps the version in that same PR.** It puts its notes in a file of their
own, `.superforge/releases/<version>.md`, headed with the next version and
the day (`# 1.1.0 (2026-12-01)`) and written as `workbench/updating.md`'s
"How a release is written" says, adds a line for it at the top of
`CHANGELOG.md`'s list, and sets `version` in
`.superforge/superforge.json` to match. A version is
`major.minor.patch`, and which number moves follows from what the PR does:
a **patch** (`1.0.1`) fixes a bug or makes a small improvement, changing
nothing a copy relies on; a **minor** (`1.1.0`) adds a feature, or changes
how something works in a way a copy takes with no changes of its own; and
a **major** (`2.0.0`) changes something a copy relies on, so a copy has
changes of its own to make, and moves only when Superforge says so, never
on an agent's own judgment. A PR that does more than one takes the
larger, and when in doubt it's a minor. Asked for a version the rule doesn't give, say which
it gives, and why, before the PR opens. Even a PR a copy has nothing to
take from, like a change to this section or a typo in the notes, is a
patch, its notes saying so. CI's `release-version` checks each PR's
version is the one right after its base's, with its notes and its line,
so of two PRs open side by side, the second to merge rebases on `main`
and takes the version after the first's. Once a release merges and passes
`check`, CI tags the merge, `v` and the version (`release-tag` in
`.github/workflows/ci.yml`), and copies update from the tags. A change a
copy has to deploy before another, like a
table its code stops reading before the table is dropped, goes in two PRs,
so two releases, each deployed before the next. A version without its
notes file, headed with it, and its line in `CHANGELOG.md` isn't tagged:
the job fails and says why: fix that, then run the job again on the
release's push (`gh run rerun <id> --failed`).
<!-- /template-only -->
