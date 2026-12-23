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
- **What was approved is what runs.** Each run checks, once, before it does
  anything, that it would still do what was approved
  ([Keeping to what was approved](#keeping-to-what-was-approved)).
- **Running a stopped run again** needs approval again
  ([Running one again](#running-one-again)).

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

### Running one again

A stopped run that's run again (`POST /api/workflows/runs/:id/retry`) goes
on from the step it stopped at, with what the steps before it saved. A job
that picks its letters, then mails them, mails the ones it had picked, even
if none would be picked now. So what the job says of a new start settles
nothing, and running it again needs a person's approval (`again.ts`):

- **whenever starting it now would**,
- **whenever it was ever held before**, however often it's run again, and
- **whenever its `outside` looks in the database**, since what's there now
  isn't what the run picked. That holds a run nobody was asked about too,
  like one from before the app had approvals.

What's left runs again at once, for whoever may start it: a job whose
`outside` answers from its input alone, and says it does nothing that needs
approval, like a cleanup's `() => NOTHING_OUTSIDE`, or a preview.

The page says which it is. For a run that stopped part way, it says that
approving carries it on, and that the numbers are for starting it over,
since nothing can say what's left of it. For one that stopped before it did
anything, the numbers are what it would do.

It takes a role that may change `jobs`, beside the route's own `workflows`.
Anyone else is refused as starting it refuses them, 403 `not-permitted` or
`read-only`, and no request is saved.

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

## Keeping to what was approved

A person says yes to what the page shows, and the run picks what it acts on
a moment later, or minutes later when a deploy comes in between. More can
come in meanwhile. Two things keep a run to the yes.

**Every run checks first** (`check.ts`), for every job, with nothing to
write: before the job's own first step, it works its dry run out again.

- One a person approved stops unless it's the same as the one they
  approved, word for word and number for number.
- One nobody was asked about stops if it would need approval by now.

It has done nothing by then, so running it again asks for approval of what
it would do now. The step is `check-approval`, in the run's list of steps,
and a run makes it once: its own work moves the numbers from then on, so one
that goes on after a restart isn't checked again.

**A run can ask what was approved**, with `context.approval()`, for what
comes in after the check. It answers null when nobody has approved the run,
and otherwise:

| `context.approval()` | What it is                                                                       |
| -------------------- | -------------------------------------------------------------------------------- |
| `at`                 | When they pressed Approve, just before the numbers were worked out the last time |
| `plan`               | The dry run they read: `{ summary, changes }`                                    |
| `outside`            | What it said it would do outside the app: `{ reaches_people, cost }`             |

A run that's been approved more than once, to run again, gets the last.

**A job that reaches people or spends, and picks what it acts on, bounds its
pick with it**, inside the step that picks:

```typescript
run: async ({ batch }, context) => {
    const ids = picked.parse(
        await context.step("pick", async () => {
            const approval = await context.approval()
            if (approval === null) {
                throw new StopRun(
                    "Nobody has approved this, so it mails nothing"
                )
            }
            return await readyToMail(context.database, {
                batch,
                // None that came in since the yes, and no more than it said
                by: approval.at,
                most: approval.plan.changes
            })
        })
    )
    // A step for each few of `ids`, which mails them
}
```

- **Both bounds**, since neither is enough alone. `by` leaves out what came
  in after the yes. `most` holds the count when something from before it was
  still being saved as the page was worked out. `plan.changes` has to count
  what the pick counts.
- **Pick everything in one step**, then act on it. A job that takes the next
  few until none are left goes on taking whatever comes in as it runs, so it
  needs the bounds at each turn, and `most` less what it has done.
- **Null is an answer to handle.** A job that only sometimes needs approval,
  like one that spends little enough, runs with null: it picks no more than
  the limit pays for (`setting("job_approval_limit")`). One that always
  needs it stops, as above. `StopRun` (`backend/workflows/define.ts`) fails
  the run at once, where any other error is tried again for 21 minutes.
- **Ask inside a step**, never beside one, and don't choose which steps run
  by it, since the answer changes when a stopped run is approved again.

A cleanup needs none of this.

## Writing one

A feature defines its jobs in its own `jobs.ts` with `defineJob`
(`define.ts`), and lists them in `app.ts`'s `APP_JOBS`, this app's own,
which `index.ts`'s `JOBS` takes after the template's, and which also
registers each one's workflow (`backend/workflows/index.ts`):

- **`name`**, in the route: never rename one that has shipped, since its
  runs are recorded under it (its workflow is `job-<name>`).
- **`description`**, for the person or Claude choosing it, saying what it
  takes.
- **`input`**, a zod schema, checked before anything runs. A run reads its
  input again as it starts, so the schema has to read what it answers as the
  same: `.trim()`, `.default()` and `z.coerce` do, and a `.transform()` that
  turns `"one,two"` into a list, or cents into dollars, doesn't. The dry run
  refuses such a job, 400 `invalid`, and says why. Take the input as it
  comes, and change it in `plan`, `outside` and `run`.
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
  One that reaches people or spends keeps to what was approved
  ([above](#keeping-to-what-was-approved)).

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

**Say `reaches_people` from the input, not from what's there now.** A job
that mails whatever is ready reaches people, even while nothing is:

```typescript
// Wrong: with none ready it starts with nobody asked, and more come in
outside: async (database) => {
    const ready = await countReady(database)
    return { reaches_people: ready > 0, cost: ready * POSTAGE }
}
```

**Answer before looking in the database** when the input settles it, as the
preview above does. A stopped run of a job that had to look needs approval to
run again ([Running one again](#running-one-again)). Look only in the
database it's handed, never one it gets another way.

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
