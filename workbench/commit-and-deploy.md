# Commit and deploy

Read this before committing, opening a PR, or shipping anything.

## Everything reaches `main` through a pull request

Work on a branch, one per task, named for it:

```bash
git switch main && git pull
git switch -c home-page-copy
```

Commit there as you go, and **once the change you were asked for is done,
ship it**: push the branch, open the PR and merge it once `check` passes
("Pull requests", below). Being asked for a change is being asked to ship
it, so don't wait to be told to open the PR, or to merge it. Commit
path-limited, and check `git status --short` first so you don't sweep up
someone else's uncommitted work:

```bash
git commit -m "<what it does>" -- source/frontend/routes/index.tsx README.md
```

Merging a PR is shipping it (below), so a ruleset on `main` keeps a broken
build off production: `main` can't be deleted or force-pushed, and it
changes only through a pull request with a passing `check`, with no
approvals (a solo developer can't approve their own PR). The ruleset is
in the codebase, `.github/rulesets/main.json`, as Railway is in
`.railway/railway.ts`, and `pnpm github:ruleset` puts it on the
repository on GitHub: it makes the ruleset, or makes the one there match
the file, as whoever `gh` is logged in as. Change the file, never the
ruleset in GitHub's settings, then run it again. Nothing else depends on
the ruleset: CI runs and Railway deploys the same without it.

## What runs on your own computer

**Before you deploy, run formatting, linting and the type check, and never
the build:**

```bash
pnpm format           # formatting and linting, both biome's
pnpm typecheck        # the type check
pnpm database:check   # only when the change has a migration
```

Then push. GitHub runs everything else, the build included, and nothing
deploys until it has passed ("What GitHub runs", below).

Agents often work side by side on one computer, and a few test runs or
builds at once are enough to make it unusable. So on a Mac or Windows, the
commands themselves keep to this (`workbench/scripts/local-limit.ts`):

- **One test file at a time**: the one you're writing, by its path, with
  `pnpm exec vitest run <file>`. A run that matches more than one file
  doesn't start, whether it names none, a folder, several, or a part of a
  name that several share. Run it from the top folder with pnpm: Vitest
  reads the configuration, this limit with it, only from the folder it
  starts in.
- **The full check, the build, the smoke test and the upgrade test never
  start**: `pnpm check`, `check.sh`, `pnpm build`, `pnpm smoke-test` and
  `pnpm database:upgrade-test`.
- **Two tests or type checks at once, on the whole computer**, counting
  every checkout of every app that has this limit. A third waits up to 45
  seconds for one to finish, then stops. Type check with `pnpm typecheck`,
  never `tsc` itself, which isn't counted.
- **No test starts on an overloaded computer**: one whose load over the
  last minute is more than twice its cores. A type check still does, since
  a push needs it. Windows doesn't report its load, so there only the rest
  applies.

**When a command refuses, that's the answer, not a problem to solve.**
Don't look for another way to run it, and don't keep trying: push, and let
GitHub check it. It fails the command, so a refusal never passes for a
test that passed. If it was the type check, every place was taken: run it
once more when you're ready to push, and if it still can't start, push
without it, since GitHub runs it too.

**Nothing is limited on GitHub, on Railway or on Linux**, which can't be
told from a server: there, keeping to this is up to you. Nor is anything
when the limit can't tell what's running, as in a sandbox that allows no
ports.

### Turning the limit off, if it's your computer

This is for the person whose computer it is, and it's only theirs to
choose: an agent never does it, and never suggests it to get a command
through. On a computer with room to spare, make an empty file in your home
folder, and nothing is limited in any app on it until you delete the file:

```bash
touch ~/.superforge-local-limit-off
```

On Windows, in PowerShell: `New-Item ~/.superforge-local-limit-off`.

## What GitHub runs

CI's `check`, on every PR. It runs `pnpm check`, exactly, its parts side
by side as its jobs: biome in read-only mode, the migration check, the
typecheck, the tests against a Postgres of the runner's own with the
upgrade test, the production build with its prerender, and the smoke
test (`workbench/scripts/check.sh`). Push, and when it fails, read the
failing job's log (`gh run view <id> --log-failed`), fix that, and push
again.

## CI and deploys

`.github/workflows/ci.yml` runs on every pull request and every push to
`main`:

- **Every PR runs all of `pnpm check`**. The required `check` job runs
  `workbench/scripts/check.sh code` while the tests run. It checks Biome,
  the CI verifier, the load order check, the tests' stand-ins
  (`stand-ins.mjs`), the limit on your own computer (`local-limit.ts`),
  migrations and types, builds and
  prerenders the app, then runs the production smoke test. `pnpm typecheck`
  runs TypeScript 7, which is a native compiler.
  The matrix in `.github/workflows/tests.yml` runs the entire Vitest
  suite in a single shard (`[1/1]`). To spread a larger suite over
  more runners, list every shard in order, for example `[1/2, 2/2]`.
  An empty shard fails the check. Hosted Linux runners keep temporary
  database files in memory when there's room in `/dev/shm`.
  Each runner has its own Postgres. Each database test gets a
  fresh database. The upgrade test applies the base's migrations, fills
  the tables with sample rows, then applies the PR's migrations and checks
  the journal. The base is the first parent of GitHub's test merge, checked
  against the PR event. A missing commit fails the job.
- **Installing dependencies** (`.github/actions/install/action.yml`)
  uses the Node and pnpm versions in `package.json`. The cache holds
  `node_modules` from a frozen install, saved before running tests. A change
  to Node, platform, package manifest, lockfile, pnpm configuration or
  patches gets a new install. GitHub keeps caches written by a PR under
  its merge ref. A push seeds the cache on `main`, which PRs can read.
- **The smoke test** (`workbench/scripts/smoke-test.mjs`, the end of
  `production`) first checks that the build reads no value before it's set
  (`check-load-order.mjs`; "When the build reads a value too early", below).
  Then it does with the build what a deploy does, on a new database of its
  own: `pnpm database:migrate` from empty, the server started as
  `.railway/railway.ts` starts it, then
  `/api/health`, every prerendered page (including a check for a failed
  React boundary in a 200 page), a hashed asset, `/api`, the admin
  and a missing page, each with the status and cache header
  `source/node.ts` promises, a POST to a page refused 405, every answer's
  security headers, each page's credit to the template, and the line that
  closes it to a team's test link until its browser is marked; then that
  the server launched its workflows, that login answers 503 with no secret
  key rather than showing a code, and last, that it stops as Railway stops
  it, SIGTERM to that one process, sending its traces to a collector and
  exiting 0. So a value the build leaves `undefined`, a start that
  crashes, a migration that won't apply from
  empty, a broken cache header, workflows that never start, a build that
  would show login codes, tracing that sees nothing or a server that
  can't stop cleanly fail the PR, not the deploy.
- **`check`** looks up each test job on this run through GitHub's API
  (`workbench/scripts/jobs.mjs`). It passes only when the code,
  production start, every shard and, when it applies, the
  `release-version` step have passed. Read a failure with
  `gh run view <id> --log-failed`. Keep the name `check`, which the
  ruleset requires.
- **When a PR's failure isn't the change**, rerun only what failed, with
  `gh run rerun <id> --failed`: the shard that failed, and `check`, which
  waits for it. The shards that passed still count. Every attempt tests
  the same merge over the same base, and each shard has the same files
  every time, so together they're every test on that merge. Then find why
  it failed and fix that: a rerun only gets this PR through.
- **On a push to `main`**, `check` first looks for a passed PR
  (`workbench/scripts/reuse.mjs`). GitHub records the test merge's SHA
  on the run because the tests use a local reusable workflow. The PR
  must have merged as this push, with exactly the same tree (including
  the workflow files), previous tip and head commit that GitHub tested.
  The verifier checks the run and each required job through GitHub's API.
  Each shard checks its number and total against the matrix, and the
  verifier requires the full sequence of successful jobs. Keep job and
  step names in sync with the verifier and its tests. No result comes
  from the PR's cache or an artifact. This saves repeating a passing
  run, so a flaky test gets one chance to fail. To force another full
  check, rerun the push.
  A PR that passed once it was rerun counts like one that passed at
  first, as long as every attempt tested that same merge. A fork, an
  ambiguous, canceled or failed PR, a different base, a squash or
  rebase, an API that stays unavailable or any other missing proof runs
  the whole gate again, on one machine, which takes several times as
  long as the PR did. The upgrade starts at the tip before the push, or
  the pushed commit on the first push to a new branch.
- **`railway-apply`**, on a push, runs `railway config apply --yes` once
  `check` passes. To avoid loading the whole app, it caches the pinned
  CLI and the locked Railway SDK on `main` before using the token.
  It tests that the CLI starts and this checkout's configuration loads.
  On a miss or a failed check it installs the full frozen dependencies
  and the CLI. A failed copy or save can still use that install to apply.
  A PR can't write a cache that `main` can restore. If an exact cache
  hit keeps failing to load, bump the cache key in the workflow.
  Only the apply step on main receives production's token. A project
  token can read production's secrets and change anything in its
  environment. The PR jobs run without it. To preview changes, run
  `railway config plan` in a checkout linked with `railway link`. Until the
  repository has the `RAILWAY_TOKEN` secret ("Setting up Railway", below),
  it skips with a notice, so a new copy's pushes pass before it has a
  Railway project.
- **`release-version`**, on a PR to the template, checks the PR is a
  release (`README.md`, "Releases"): its version in
  `.superforge/superforge.json` is the one right after its base's, with
  its notes in `.superforge/releases/` and its line in `CHANGELOG.md`.
  It runs first in `check`. Of two PRs made side by side, the second to merge
  conflicts on the version once the first has, and after its rebase this
  checks it took the version after the first's. A copy skips it, and so
  do Dependabot's PRs.
- **`release-tag`**, on a push, in the template only, tags a release once
  `check` passes. When the version in `.superforge/superforge.json` has no
  tag yet, it tags the commit on `main` that set that version, `v` and the
  version, and pushes the tag, which is the release going out (`README.md`,
  "Releases"). It refuses a version without its notes,
  `.superforge/releases/<version>.md` headed with it, and its line in
  `CHANGELOG.md`, since the agent updating a copy reads those notes first. A copy skips it
  (`github.event.repository.is_template`), since a copy's version says
  which template release it's on. Railway waits for the whole run, so a
  release whose tagging fails doesn't deploy the template's own site
  either.

**Workflow permissions** default to reading code. Only `check` also reads
PRs and Actions runs. Only `release-tag` can push a tag.
**Give write access only to people you trust with production.** A writer
can edit a workflow on a branch to use a [repository secret](https://docs.github.com/en/actions/reference/security/secure-use)
before merge. The read-only permissions limit `GITHUB_TOKEN` alone.
Each job stops within 15 minutes, but for `check`: 20 on a PR, where it
waits for the shards, and 45 on `main`, where it may run everything. A
new push to a PR's branch cancels the previous run. On `main`, checks
can finish out of order. Applies queue up, one at a time. Each verifies
the current tip of `main` just before applying. A superseded push fails
there to keep it from deploying over a newer one. CI reads Node's
version from `engines` in `package.json`, as Railway does, so the two
can't drift.

**Dependabot**, in the template, opens a PR a month for what's out of date
(`.github/dependabot.yml`): one for GitHub's actions, one for the
dependencies' minor and patch releases, one each for Biome's and DBOS's,
and one each for a major release. A major that can't be taken is ignored
there, with the reason, so none sits open: `@types/node`'s move with Node.
Each passes `check` before it can merge, like any PR. It rebases one only
when asked, with `@dependabot rebase` in a comment on the PR
(`rebase-strategy: disabled`), never as a merge puts it in conflict: each
of Dependabot's runs is a GitHub Actions run on `main`'s latest commit,
which Railway waits for as it does CI's (below), so a rebase of its own
that failed would skip that merge's deploy. Ask for one once `main`'s
latest push has deployed, for the same reason. A copy has no
`dependabot.yml`, since each of the template's releases brings its
dependencies, as tested, and an update takes the release's version of
every one (`workbench/updating.md`). It gets security fixes as soon as
there's one instead, once Dependabot's alerts and security updates are on
(Settings → Code security), which its setup turns on. A security fix's PR
rebases by itself, with no `dependabot.yml` to say otherwise, so one of
its runs can skip a deploy too (below).

**Railway deploys each push to `main`** through its GitHub connection,
once every GitHub Actions run on its commit has passed, CI's whole run and
any other, like Dependabot's (Wait for CI: `checkSuites` in
`.railway/railway.ts`), so its configuration is applied before its code
deploys, and a push whose `check` or apply fails doesn't deploy, even once
a re-run passes (below). It builds
with `pnpm build` (Railpack, on Node 22 from `engines` in `package.json`),
then runs `pnpm database:migrate` before the new deployment starts, while
the one before still serves (`source/database/migrate.ts`): every pending
migration in one transaction, with a 10-second lock timeout, then DBOS's
own, in its `dbos` schema. One that fails rolls back, and Railway stops the
deploy with the current version still serving. Then it starts the server
(`source/node.ts`) with `package.json`'s `start` command, run itself rather
than through `pnpm start`, so the server is the container's first process
and gets Railway's SIGTERM (`.railway/railway.ts`), and moves traffic to the new deployment only once
`/api/health` answers, which needs the database, so one that doesn't start
never serves. Meanwhile its workflows wait at the gate the old one holds
(`source/backend/workflows/README.md`). The old one gets SIGTERM, stops its
workflows, which lets the new one's launch and carry on whatever runs were
left, finishes its requests, sends its last spans and exits. Read a
deployment's logs with `railway logs`, in a checkout linked with `railway
link`, or with the Railway MCP server, and its traces on the project's
Traces page or with the MCP's `list-traces` and `get-trace`
(`workbench/writing-code.md`, "Logging and tracing").

**The project's configuration is `.railway/railway.ts`**, Railway's
infrastructure as code: the app service, its build, pre-deploy migrations,
start, healthcheck, CDN, tracing and variables, the Postgres database with its
point-in-time recovery bucket, and the `Storage` bucket for the app's
files. Railway doesn't read it as it deploys. `railway config plan` shows
what applying it would change, and `railway config apply` changes it; CI
applies it on each push (above), with the `RAILWAY_TOKEN` secret.
**Change Railway in `.railway/`, not the dashboard**: the app's own in
`app.ts`. Each push's apply puts
back any setting the file says otherwise, and the file owns every service variable: one set only in
the dashboard is a deletion the apply refuses, which fails the push and
skips its deploy. A secret goes in as `preserve()`, which keeps the value
set in the dashboard.

The apply refuses any destructive change (deleting a service, a volume or a
variable), since CI runs it without `--confirm-destructive`. When a PR means
one, the human applies it by hand once the PR merges, with `railway config
apply --confirm-destructive` in a checkout linked with `railway link`, then
re-runs the failed job, which finds nothing left to change, and once it
passes deploys the push (below), since the re-run alone doesn't.

**A project token can't turn tracing on or off** (Railway's `railway
trace` docs), so a change to the service's `tracing` in the file is made
with a login before the PR merges, `railway trace enable --service app`
(or `disable`), in a checkout logged in with `railway login`, and CI's
apply then finds nothing to change. The first apply, run by hand ("Setting
up Railway", step 3), turns it on with the rest.

**A push whose run fails never deploys, even once a re-run passes.**
Railway skips its deployment as soon as the run fails (Railway's docs,
"Wait for CI"), and the service's deployments list keeps it as `SKIPPED`,
which can't be redeployed. So when a push to `main` fails for a reason
that isn't its change, like a flaky test or a download that failed for a
moment, re-run what failed (`gh run rerun <id> --failed`): when that's
`railway-apply`, the re-run applies the push's configuration. Then, once
the run has passed, the human deploys it from Railway's dashboard: ⌘K
(Ctrl+K off a Mac) in the project, then Deploy Latest Commit for the `app`
service. That deploys `main`'s latest commit, so if another push has come
since, its run has to have passed too. Or leave it for the next merge,
whose deploy brings this push's code with its own, and if a later push
has deployed already, it's out. `railway redeploy` and the Railway MCP's
`redeploy` don't do it: they deploy the last deployment again, the commit
before.

**A push whose CI passed can still be skipped**, when another run on its
commit failed: Railway waits for every GitHub Actions run on a commit, not
only CI's, and skips the deploy as soon as one fails (Railway's docs,
"Wait for CI"). Dependabot's work runs there too, each run on `main`'s
latest commit as it starts, named `Dependabot Updates`, its event
`dynamic`: when it looks for updates (a security fix, in any copy; in the
template, its monthly updates and the push that changes
`.github/dependabot.yml`) and when it rebases a PR. One that fails, often
over a dependency's newest release, which it can't find yet, skips that
commit's deploy if it's still waiting. So when a push's CI passed but its
deployment is `SKIPPED`, list every run on its commit, here `main`'s
latest, or another by its full SHA:

```bash
git fetch && gh run list --commit "$(git rev-parse origin/main)"
```

A failed `Dependabot Updates` run says nothing about the push's code, so
there's nothing to fix, and re-running it wouldn't bring the deploy back
(above). The human deploys the push from Railway's dashboard, as above
(⌘K, then Deploy Latest Commit for the `app` service), or it goes out with
the next merge. A failed run of CI's own is the paragraph above.

**A security update that fails every time it runs** keeps skipping
deploys until its alert closes. It's usually a package another one brings
in (a transitive dependency) at a version below the fix, which Dependabot
can't move without a release of the package that brings it in. Pin the
patched version in `pnpm-workspace.yaml`'s `overrides`, ranged to match
only the versions below the fix, as the template does for `cross-spawn`,
`minimatch` and `esbuild`, then `pnpm install`, and check what loads it
still works. The alert closes once the lockfile has the patched version,
so Dependabot's runs stop. Once the package that brings it in updates past
the fix, the range matches nothing and the override can go.

**Production runs only what's merged.** Its code only changes by merging a
PR, so every deploy has passed `check` first: there's no `railway up` from
a checkout, and Deploy Latest Commit, above, deploys only what a merge put
on `main`, once its run has passed. The one other way a version goes out
is a variable changing in Railway, which redeploys the running code with
it.

### When the build reads a value too early

The smoke test can fail with a line like this one, in the failing job's
log:

```
✗ source/backend/orders/workflows.ts reads ACCESS as the server loads,
  before source/backend/auth/app.ts sets it (output/server/…js:1234)
```

**It's a real fault, though every test passes.** The two files import each
other in a circle, often through several between them, and the first copies
the second's value as it loads. Which of them loads first depends on every
import in the app, so a new one in a file that has nothing to do with
either can set it off, and the tests load them from somewhere else in the
circle. JavaScript throws when a `const` is read too early, but Vite writes
the build's as `var`, so the copy is `undefined` until the next deploy, and
what uses it fails later, perhaps without a word. So never merge past it.

**Fix the file that reads it**, not the import that set it off, since the
next one would again:

- **Read it as it's used**, in a function, or a getter for a value kept in
  an object, as long as nothing spreads or copies that object as it loads:

  ```typescript
  // Copied as the file loads: `undefined` in some orders
  const LIVE = { access: ACCESS }

  // Read as it's used: right in every order
  const LIVE = {
      get access() {
          return ACCESS
      }
  }
  ```

- **Hand it on without a copy**, when a file only names another's value:
  `export { CUSTOMER_LOGINS as OTHERS } from "@/backend/customers/login"`,
  never `export const OTHERS = CUSTOMER_LOGINS`.
- **Or break the circle**: what both files need goes in a file of its own
  that imports neither.

When the line says the reader is `called by` another file, that file calls
its function as it loads: make the call where its answer is used. The names
come from the notes the bundler leaves in the build, and it can move a
short list into the file that uses it, or leave a file's note out. So when
a file it names doesn't have the value, search `source/` for the value's
name. The line in `output/server/` is always right.

**The check is Node itself** (`workbench/scripts/check-load-order.mjs`): it
loads a copy of the build in which reading a value too early throws. It
names the first in each part of the server, so once that's fixed, another
can show.

**"The built server doesn't load with none of the shell's variables"** is
the other way it fails. The copy gets no variable, so nothing it loads can
use a key. Most likely a file reads a variable as it loads and throws
without it, like `const client = new Client(process.env.CLIENT_KEY)`: read
it where it's used instead. The error under it says which file. A part the
server only loads later fails nothing this way: the log says it wasn't
checked.

## Setting up Railway

Once per copy of this codebase, before its first deploy, in this order.
The steps marked **(the human)** are the owner's: an agent says what's
needed and why, and either opens the page and waits, or, if they'd rather,
does it in their own browser with them logged in, while they type every
password, code and key themselves. An agent makes no token or key but a
test key (step 5), and changes no repository setting but the `main`
ruleset, from its file, and Dependabot's alerts and security fixes
(step 4).

**What you'll need**, before step 1:

- **Accounts**: GitHub, holding this repository, private. GitHub has
  rulesets on a private repository only on a paid plan (Pro, Team or
  Enterprise): on a free one step 4 says so and goes on, and the copy runs
  without its ruleset. Railway, on the Hobby or Pro plan. And Superforge,
  on superforge.studio, for the app's project on Superforge Infra, which
  sends the login emails: production's login doesn't work without it
  (step 5). Infra is Superforge's hosted service; its price and terms are
  Superforge's, on superforge.studio.
- **CLIs**: the Railway CLI, at the version CI uses, which `pnpm railway`
  runs with nothing installed (`package.json`): wherever this file says
  `railway`, `pnpm railway` works the same. And GitHub's `gh`
  (<https://cli.github.com>), logged in with `gh auth login`.
- **Superforge's MCP**, `superforge` in `.mcp.json`, which the owner
  approves and logs in to once, with `/mcp`.
- **Two secrets**, both the owner's to make and set, never an agent's,
  each pasted in the page it goes in: `INFRA_SECRET_KEY`, a variable on
  the Railway service (step 5), and `RAILWAY_TOKEN`, a repository secret
  (step 7).

1. **(The human)** A Railway account on the Hobby or Pro plan, with
   Railway's GitHub app allowed to read this repository (railway.com →
   Account Settings → GitHub).
2. Name things for the business in `.railway/app.ts`: the project, the
   repository, the service's Railway address, `<name>.up.railway.app`,
   which has to be free across all of Railway (the first apply needs it,
   so a new copy always has one: "Domains", below), and the region nearest
   its customers, which the app, the database and the buckets share. The
   service is `app`, in every copy.
3. Make the project, from the repository's root, logged in with `railway
   login` (which waits until the owner has approved it in the browser). An
   agent's shell can't answer the apply's prompt, so `--yes` confirms it:

   ```bash
   railway init --name <project>
   railway config apply --yes
   ```

   The first apply makes the service and its Postgres, with point-in-time
   recovery on (`writing-code.md`, "Restoring production"). Railway may make
   the database in its default region whatever `region` in
   `.railway/app.ts` says, and leave
   Wait for CI off on the new service: run `railway config plan`, and if it
   shows either, `railway config apply --yes --confirm-destructive` once
   more (moving an empty database loses nothing). Then check that recovery
   is on:

   ```bash
   railway postgres pitr status --service Postgres
   ```

   It says `Status: enabled` and `Bucket wired: yes`. Within about ten
   minutes, the database's logs (`railway logs --service Postgres --lines
   100`) show its first full backup end with `completed successfully`;
   until then there's nothing to restore from. If the status says
   `disabled`, run `railway postgres pitr enable --service Postgres`, then
   make `.railway/railway.ts` match what it changed, so the plan is clean.

   Tracing (`tracing` in `.railway/railway.ts`) is a Railway preview,
   behind the account's Tracing beta. If the apply refuses it, or the
   service shows no traces, turn the beta on in the account's settings on
   Railway, or set `tracing: { enabled: false }` in the file. The app runs
   the same without it: `source/tracing.ts` stays off without the `OTEL_*`
   variables, and its logs are all there is to read.
4. The repository's settings: Dependabot's alerts and security fixes, then
   the `main` ruleset (above), from its file. An agent runs them, with the
   owner's `gh` login. On a GitHub plan with no rulesets for a private
   repository, the last says so and passes: tell the owner in one line, and
   go on.

   ```bash
   gh api -X PUT "repos/{owner}/{repo}/vulnerability-alerts"
   gh api -X PUT "repos/{owner}/{repo}/automated-security-fixes"
   pnpm github:ruleset
   ```

5. Login, through Superforge Infra (`source/backend/infra/README.md`):
   1. The project: `project_id` in `.superforge/superforge.json` names
      it, which Superforge's MCP reads (`get_project`). Without one, the
      MCP lists the owner's projects or makes one (`create_project`), and
      its ID goes there. Nothing in the app reads it, but it's how
      Superforge's tools, and an agent, know which Infra project this
      codebase is. Its name is what its login emails say they're from
      (`Acme Plumbing <login@system.superforge.studio>`), which
      `describe_project` sets.
   2. **(The human)** On the project's Setup page on superforge.studio,
      makes a secret key (`sf_secret_…`, shown once), sets it as
      `INFRA_SECRET_KEY` on the `app` service, in Railway's dashboard (the
      service's Variables), and deploys the change Railway stages.
      `.railway/railway.ts` keeps it with `preserve()`. Until it's set, the
      site works but login answers that it's down.
   3. For development, a test key (`sf_test_…`) as `INFRA_TEST_KEY` in the
      checkout's `.env` (`.env.example`), which the MCP's
      `create_test_key` makes. Optional: without one, a dev server logs in
      through a stand-in. A test key stops working once it goes its idle
      limit without a call: make a new one the same way.
6. Merge to `main`. Railway deploys it once its CI run has passed. Then
   add the service's Railway address to the project with the MCP's
   `add_domain`: Infra asks the app there to prove it's the project's,
   which works once the app is live with its secret key, and says whether
   it did. **Until one of the project's domains is proven, its key sends no
   login emails**, and after, a login email links back only to a proven
   domain. Open the address: the home page loads, `/login` emails a code,
   and `get_project` shows the secret key used.
7. **(The human)** Check that every repository writer is trusted with
   production ("Workflow permissions" above). Create a project token for
   the `production` environment (the project's Settings → Tokens on
   Railway) and set it as the repository secret that `railway-apply` uses.

   ```bash
   gh secret set RAILWAY_TOKEN
   ```

   It asks for the value, so it never lands in the shell's history. Where
   there's no terminal to type it in, the owner saves it on GitHub
   instead: the repository's Settings → Secrets and variables → Actions →
   New repository secret, named `RAILWAY_TOKEN`. Until it's set,
   `railway-apply` skips with a notice and pushes still deploy, so it can
   come last. **Once it's set, keep it set**: a push that skips deploys its
   code without applying its configuration. **If the token is revoked or
   expires, `railway-apply` fails on every push, so Railway deploys
   nothing** (Wait for CI): set a new one, re-run the latest push's failed
   job (`gh run rerun <id> --failed`), and once it passes, deploy that push
   ("CI and deploys", "A push whose run fails"), since the re-run alone
   deploys nothing.

Nothing for cloud agents: an agent needs no credential to develop or
test, since `pnpm dev` and the tests run against the checkout's
own Postgres, which `pnpm install` brings.

## Domains

The app answers at Railway's address for it, `address` in
`.railway/app.ts`, which `.railway/railway.ts` makes the app's
`networking.serviceDomains`. The first
apply makes it with the service, since Railway's CDN needs a public domain
to start on (an apply without one fails, saying so). **After that the file
doesn't keep it**: if it's deleted, the plan doesn't notice, and it comes
back only from the service's Settings → Networking → Generate Domain. A
custom domain joins it in `domains`, in the same `.railway/app.ts`, which
`railway.ts` makes its `customDomains`.

**`address` is optional, but only after the first apply.** An app whose
Railway address has gone, and has a custom domain, leaves `address` out of
`.railway/app.ts`, so the file declares no `serviceDomains` and says
nothing Railway doesn't serve. A new copy keeps it until the first apply
has run, which needs a public domain to make the service.

**The file can keep a custom domain but can't create one**: `railway
config plan` refuses a new name under `customDomains`. Add it first with
`railway domain <name> --service app`, which prints the two DNS
records it needs, then list it in `domains` in the same change, so the
next apply keeps it rather than deleting it.

**(The human)** adds those records where the domain's DNS is, or an agent
does, in their own browser with them logged in, if they'd rather: a CNAME (at
the apex, `@`, for a bare domain; most DNS hosts flatten it) to the
service's `*.up.railway.app` target, and a TXT record at `_railway-verify`.
On Cloudflare, make the CNAME **DNS only (gray cloud), not proxied**, so
Railway's CDN is the one cache in front of the app. A proxy in front of
Railway also hides each visitor's address: the app reads it from
`X-Real-IP`, which is whatever connected to Railway's edge, so behind
Cloudflare's proxy every visitor would share Cloudflare's addresses, one
country and one rate limit. Railway issues the
certificate within minutes; `railway domain status <id>` shows it.

Then add the custom domain to the app's Infra project too, with
Superforge's MCP, `add_domain`, once it answers, so Infra can prove it's
the app's and login emails link back to it ("Setting up Railway", step
6).

## Caching

Railway's CDN serves the app at the edge (`cdn` in `.railway/railway.ts`,
<https://docs.railway.com/networking/cdn>), and `source/node.ts` says what
it, and browsers, may keep:

| What                                          | `Cache-Control`                       | Kept by the edge                |
| --------------------------------------------- | ------------------------------------- | ------------------------------- |
| The hashed build files, under `/assets/`      | `public, max-age=31536000, immutable` | for good                        |
| The prerendered pages                         | `public, max-age=0, s-maxage=86400`   | a day, or until the next deploy |
| Anything else in `public/`, like the favicon  | `public, max-age=0, s-maxage=3600`    | an hour                         |
| The web app manifest, `/manifest.webmanifest` | `public, max-age=0, s-maxage=3600`    | an hour                         |
| The service worker, `/service-worker.js`      | `no-cache`                            | never without asking the server |
| `/api/*`, and anything rendered on request    | `no-store`                            | never                           |

**Each deploy purges every page from the edge** (`purgeOnDeploy: "html"`,
Railway's default, written out in the file), so there's no purge job. The assets stay, so a page
still open across a deploy can fetch the old ones it asks for. And the
page learns there's a newer build from the first answer the API gives it,
which names its build (`App-Build`, `source/utilities/build.ts`): from then
on the admin offers a reload, and moving to another page loads the new
build (`source/frontend/new-version.ts`). An old asset the edge never kept
reloads the page into the new build too (`router.tsx`). Browsers ask
for a page again on every visit (`max-age=0`), and the edge answers. A
changed favicon, icon or app name takes up to an hour to show; `railway cdn purge all` clears
it sooner. The service worker is never kept, so a browser checking for a
new one gets the one deployed. A page that shows something different to each person mustn't be
prerendered, and its response must say `private` or `no-store`.

To see what the edge did, read a response's `x-cache` header (`HIT`,
`MISS`, `STALE`, or `DYNAMIC` for what it doesn't keep):

```bash
curl -sI https://<domain>/ | grep -i -E "x-cache|cache-control|age"
```

## Pull requests

**What you're asked to change, you ship, merge and all.** "Fix this",
"add that", "yes, make the change" and "open a PR" each mean: push the
branch, open the PR, and merge it once `check` passes, without asking
again. Merging deploys it, and the human looks at what's live, not at the
PR; if it's wrong, the fix is the next PR, which ships the same way. Leave
a PR open only when the human says to ("just the PR", "don't merge yet",
"let me look first"), or when it waits for their go (below). A question,
an investigation or a plan ships nothing: say what you'd change, and do
it once they say yes.

Push the branch and open the PR with `gh pr create`:

- **In the template itself** (its `README.md` still has its "This
  template" section), **read that section's "Releases" first**: a PR that
  changes what a copy gets is a release, with its version and its notes
  in the same PR.
- **Title it with what changed**, by area: `website: the services page`,
  `api: book a call`, `database: customers`.
- **Put anything the human has to do around the merge in the body**: a
  secret to set, a DNS record, a destructive apply to run.
- **Say which kind its migration is, and why**, when it has one: one that
  merges once `check` passes, or one that waits for the human's go
  (below), naming the statements that decide it.
- **Call out a changed URL**: a renamed page breaks links to it unless it
  redirects.
- **Watch `check`** with `gh pr checks --watch`, and fix anything it finds.
  **Merge once every check on the PR's latest commit has passed**
  (`gh pr merge --merge`), then `git switch main && git pull`: never while
  one is pending or has failed, and never on an empty list, which only
  means they haven't started yet. Don't count on GitHub to refuse: a
  repository without the `main` ruleset merges a failing PR.

**A PR waits for the human's go only when merging it does what reverting
it can't undo.** Open it and watch `check` as always, then say what it's
waiting on and why, and merge once they say so:

- **A destructive migration**: one that loses data, rewrites values
  already there, or breaks the code on `main` before it. The deploy runs
  it on production's data before the new code starts, and reverting the
  PR doesn't run it backward: a dropped column stays dropped, a rewritten
  value stays rewritten, and the reverted code meets a schema it can't
  use, so production stays broken. Decide by reading the SQL in
  `source/database/migrations/`, the generated and any written by hand,
  a statement at a time:
  - **Waits**: dropping or renaming a table or a column, changing a
    column's type, adding `NOT NULL` to a column already there without a
    default, and any `UPDATE`, `DELETE` or `TRUNCATE`.
  - **Merges once `check` passes**: a new table, a new column that's
    nullable or has a default, a new index, a new constraint or foreign
    key. None loses or rewrites what's there, production's database has
    point-in-time recovery (`workbench/writing-code.md`, "Restoring
    production"), and `check`'s upgrade test applies the migration over
    sample rows in every table, so it's as safe to merge as code.

  One statement that waits makes the whole migration wait, and a
  statement neither list names waits if it fails any of the three tests
  above, or when in doubt.
- **Anything else that changes production's data as it deploys**, like a
  shorter retention, whose runner deletes what's past it within the hour,
  or code that rewrites existing rows as it starts.
- **Production's own setup**: a change in `.railway/` that adds or removes
  a resource (a service, a database, a bucket, a volume, a domain) or a
  variable, which costs money or takes a destructive apply to undo; or a
  step only the human can take before the merge, like a secret to set, a
  DNS record, or tracing turned on or off with a login. Merged before
  it's done, the deploy fails or production breaks.

Everything else merges once `check` passes: a fix, a feature, a page and
its copy, a migration that only adds, a dependency, CI, the guides, or a
change to one of Railway's settings.

## Variables and secrets

The server's configuration is Railway variables on the app's service,
named in `.railway/railway.ts`: `DATABASE_URL` (a reference to the
database's), the `Storage` bucket's S3 credentials as `STORAGE_*`
(references to the bucket's), `LOCATION_DATABASE` (which of DB-IP's
databases places a visitor by their IP address,
`source/backend/visits/README.md`), and any secret as `preserve()`, whose
value the human sets in Railway's dashboard, like `INFRA_SECRET_KEY`,
login's key ("Setting up Railway", step 5). Railway provides its own
beside them, which the file doesn't name: the `RAILWAY_*` ones, and, while
the service is traced (`tracing` in the file), the `OTEL_*` ones that say
where its collector is, which turn the server's tracing on
(`source/tracing.ts`). A new one of the app's own goes in `env` in
`.railway/app.ts` first, never in `railway.ts`, which is the template's,
since the two own every variable on the service between them (above),
and a new secret is named in the PR so the human sets it before the
merge. Never put a secret's value in the
file, and never commit one: `.env*` is ignored for that reason.

A dev server needs none of them: it uses the checkout's own Postgres,
keeps files in the checkout's `.storage/` folder, logs in through Infra
with a test key from the checkout's `.env`, or a stand-in without one,
places no visitor, and reads anything else from the shell that started it.
