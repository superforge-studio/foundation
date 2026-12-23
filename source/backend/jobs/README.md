# Jobs

A job is a change to the app's data that someone starts on purpose:
cleaning up old rows, fixing a batch of contacts, filling in a new column.
**Its code is in the codebase**, reviewed and deployed like anything else,
and it runs as a workflow (`backend/workflows/`), in batches, picking up
where it stopped if the server restarts. Nothing changes data any other
way: never a script run against production from a laptop, and never code
sent to the server to run. Claude reads customers' messages, so a server
that ran whatever code it was handed would run whatever a message told
Claude to send.

## Starting one

| Route                  | What it does                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/jobs`        | Every job: its name, what it does, and what it takes, as JSON Schema                                                                       |
| `POST /api/jobs/:name` | `{ input }`: the dry run, which answers `{ dry_run: true, plan: { summary, changes }, outside, needs_approval }` and changes nothing       |
| `POST /api/jobs/:name` | `{ input, dry_run: false }`: starts it, 202 with `{ dry_run: false, run_id }`, or 403 `needs-approval` with a link ([Approval](#approval)) |

A request is a dry run unless it says `dry_run: false`. Only a role that
may read the `jobs` area lists them, and only one that may write it plans
or starts one (`permitted("jobs")`). Claude calls them through the MCP's
`call_api` as the person who let it in, and since both are `POST`s, it
needs to have been allowed to act, and their role to write jobs. A run
is a workflow's run like any other, listed at `GET /api/workflows/runs`
and read at `GET /api/workflows/runs/:id`.

## Approval

**A job that reaches people, or is expected to cost more than the app's
limit, starts only once a person approves it.** Whoever starts it, Claude,
an API token or a person in the browser, what they asked for is saved in
`job_requests`, and they're refused with a link to the page that approves
exactly that:

```json
{
    "error": {
        "reason": "needs-approval",
        "message": "This needs your approval, because it reaches people and is expected to cost $30.66, above your $5 limit. Open this link and click Approve: https://example.com/admin/approve/43b8…",
        "link": "https://example.com/admin/approve/43b8…",
        "request_id": "43b8…"
    }
}
```

| What the job says (`outside`)                        | What happens         |
| ---------------------------------------------------- | -------------------- |
| It reaches no one and costs nothing                  | It starts            |
| It reaches no one, and costs no more than the limit  | It starts            |
| It reaches no one, and costs more than the limit     | A person approves it |
| It reaches people, whatever it costs                 | A person approves it |
| It costs money, and can't say how much (`"unknown"`) | A person approves it |
| It doesn't say, or working it out fails              | A person approves it |

- **The limit** is `job_approval_limit`, on Settings' Preferences, $5 until
  someone changes it. Only a person logged in themselves can: never Claude,
  an API token, or a browser logged in with a link one of those made
  (`people_only`, `backend/settings/README.md`). It's for each start on its
  own: ten jobs at $4 aren't added up.
- **A refusal always has its link.** `needsApproval` (`backend/failures.ts`)
  is the only thing that answers `needs-approval`, and it takes a request
  that's been saved with its link (`HeldJob`), which only `ask.ts` makes.
  `failure()` refuses that reason at typecheck.
- **Asking again for the same thing while it waits** answers the same
  request and the same link, whoever asks.
- **The page**, `/admin/approve/:id`
  (`frontend/components/dashboard/approve.tsx`), works its dry run out
  again as it opens, and has Approve and Decline. Its address holds the
  request's ID alone, since the app records the addresses of pages and a
  job's input can hold a customer's details. If the dry run fails, it says
  why, with no Approve.
- **Approving starts what was saved, once.** The dry run is worked out once
  more as Approve is pressed, and if it isn't the one the person was
  looking at (`seen`), nothing starts and the page shows the new numbers.
  The approval and its run are one transaction, behind the request's row,
  and the run is named for the request, so two clicks, two tabs or two
  people start one.
- **Nothing else ever starts one.** A request waits, however long, through
  a restart, a deploy or a higher limit, until someone approves or declines
  it. Asking for it again under a limit that would now let it through
  answers its link still.
- **Running a stopped run again** (`POST /api/workflows/runs/:id/retry`)
  needs what starting it does, since it goes on reaching people or spending
  from where it stopped: approval, when the job needs it, and a role that
  may change `jobs`, beside the route's own `workflows`. Anyone else is
  refused as starting it refuses them, 403 `not-permitted` or `read-only`,
  and no request is saved.

| Route                                 | Who                                                  | What it does                                                                        |
| ------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `GET /api/jobs/requests?state=`       | Who may read `jobs`                                  | Those `waiting` (the default), `approved` or `declined`, newest first, 100 at most  |
| `GET /api/jobs/requests/:id`          | Whoever asked for it, and who may read `jobs`        | The request, what came of it, and its run                                           |
| `GET /api/jobs/requests/:id/review`   | A person logged in themselves, who may change `jobs` | Its dry run now, or why it can't start                                              |
| `POST /api/jobs/requests/:id/approve` | The same                                             | `{ seen }`: starts it. 409 `numbers-changed`, `dry-run-failed` or `already-decided` |
| `POST /api/jobs/requests/:id/decline` | The same                                             | Declines it, for good. Asking again makes a new one                                 |

**To list or announce what waits**, a page reads `GET /api/jobs/requests`,
each with its `title`, who asked and its `link`, and hears each one asked
for or decided on the live kind `job-requests` (`backend/live/`). The event
`job-request-asked` (`backend/workflows/events.ts`) carries a new one's
`request_id`, queued as it's saved, for a workflow that notifies someone.
The template lists them nowhere and notifies no one.

### From a route of the app's own

A route that starts a job starts it with `startJob` (`start.ts`), which
holds it when it needs approval, and answers with the same link:

```typescript
const started = await startJob(context.var, {
    job: mailLetters,
    input: { batch },
    origin: requestOrigin(context.req.url)
})
return started.ok
    ? context.json({ run_id: started.data }, 202)
    : notStarted(context, started.error)
```

**`startJob` doesn't check who's asking.** The route does, by its own area,
so whoever may call it may start its job, or ask for it, with no need of
`jobs`. Whoever approves it always needs `jobs`.

`retryRun` (`retry.ts`) runs a stopped run again, and **does check**: it's
handed any run, so a job's runs again only for someone who may change
`jobs`, whatever area the route is in. `notRetried`
(`backend/workflows/routes.ts`) answers whatever it refuses. That one refusal
is under `refused` rather than a `reason`, so a route that reads the reasons
itself doesn't typecheck until it handles it:

```typescript
if ("refused" in retried.error) {
    return refuseNotPermitted(context, retried.error.refused)
}
```

There's no other way to start a job or run one again: `workflows.start`,
`queueWorkflow` and a script's `enqueueFromScript` throw for a job's
workflow, and `workflows.retry` answers `a-job`.

**Only a job can be held.** A route that sends or spends by itself, or
starts a workflow that isn't a job's, isn't covered, and can't be: what
approval starts is a job with its saved input. To hold that work, make it a
job, and have the route call `startJob`.

## Writing one

A feature defines its jobs in its own `jobs.ts` with `defineJob`
(`define.ts`), and lists them in `app.ts`'s `APP_JOBS`, this app's own,
which `index.ts`'s `JOBS` takes after the template's, and which also
registers each one's workflow (`backend/workflows/index.ts`):

- **`name`**, in the route: never rename one that has shipped, since its
  runs are recorded under it (its workflow is `job-<name>`).
- **`description`**, for the person or Claude choosing it, saying what it
  takes.
- **`input`**, a zod schema, checked before anything runs.
- **`plan`**, the dry run: it reads, never writes, and answers what the job
  would change, in a sentence and a count. A person approves a job on that
  sentence, so say who it reaches and with what. Leave out what moves by
  itself, like the time, since a dry run that reads differently each time
  can't be approved.
- **`outside`**, whether this start of it reaches people and what it's
  expected to cost ([Saying what it does outside the app](#saying-what-it-does-outside-the-app)).
- **`title`**, if it's worth one: what this start of it is called, from its
  input, on its approval page and in the list of runs. Its name as words,
  without one.
- **`run`**, the workflow's body: a step per batch, through operations,
  every step safe to run again (`backend/workflows/README.md`, "Steps").

### Saying what it does outside the app

`outside` answers `{ reaches_people, cost }` for the input this start has,
reading only: `reaches_people` for anything that leaves the app for a
person (a text, an email, a letter, a call, a post), and `cost` in US
dollars, what it's expected to spend with other services.

```typescript
// It only changes the app's own data
outside: () => NOTHING_OUTSIDE

// It texts people, at a price each
outside: async (database, { batch }) => {
    const ready = await countReady(database, batch)
    return { reaches_people: true, cost: ready * PRICE_OF_A_TEXT }
}

// A preview reaches no one and costs nothing, and the real thing does both
outside: async (database, { batch, preview }) =>
    preview
        ? NOTHING_OUTSIDE
        : {
              reaches_people: true,
              cost: (await countReady(database, batch)) * POSTAGE
          }

// It spends money, and there's no telling how much
outside: () => ({ reaches_people: false, cost: "unknown" })
```

Typecheck requires it. A job that gets past typecheck without it, or whose
`outside` throws, needs approval every time. Say `"unknown"` rather than
guess low: the limit holds back only what a job owns up to.

The template's example is `prune-sessions` (`backend/auth/jobs.ts`), which
deletes the sessions that have run out, 500 at a time. Its others,
in `backend/visits/jobs.ts`: `find-robot-visits` checks every visit
against the rule for robots and changes the marks that are wrong, `find-team-visits` marks
the team's every visit of a browser one of them was logged in on, and
`repair-late-visits` joins the visits a tab closed late made to the visits
that opened their pages.
