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
| `GET /api/jobs`        | Every job: its name, what it does, what it takes as JSON Schema, and any extra permission `areas` it declares beyond `jobs`                |
| `POST /api/jobs/:name` | `{ input }`: the dry run, which answers `{ dry_run: true, plan: { summary, changes }, outside, needs_approval }` and changes nothing       |
| `POST /api/jobs/:name` | `{ input, dry_run: false }`: starts it, 202 with `{ dry_run: false, run_id }`, or 403 `needs-approval` with a link ([Approval](#approval)) |

A request is a dry run unless it says `dry_run: false`. Only a role that
may read the `jobs` area lists them, and only one that may write it plans
or starts one (`permitted("jobs")`). A job that declares extra `areas`
(like `{ files: "write" }`) also requires at least `read` in each listed
area for a dry run, review or reading requests, and each area's declared
level to start, approve, decline or retry it (`whyJobNotPermitted`,
`backend/auth/logged-in.ts`), checked before planning, saving a request or
starting a run. Claude calls them through the MCP's
`call_api` as the person who let it in, and since both are `POST`s, it
needs to have been allowed to act, and their role to write jobs and reach
the job's areas. A run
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

| Route                                 | Who                                                                                              | What it does                                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `GET /api/jobs/requests?state=`       | Who may read `jobs` (omitting jobs whose extra areas they can't read)                            | Those `waiting` (the default), `approved` or `declined`, newest first, 100 at most, each with `areas` |
| `GET /api/jobs/requests/:id`          | Whoever asked for it, or who may read `jobs`, while they can read every extra area the job lists | The request, what came of it, and its run                                                             |
| `GET /api/jobs/requests/:id/review`   | A person logged in themselves, who may change `jobs` and read every extra area the job lists     | Its dry run now, or why it can't start, and how far a stopped run had got                             |
| `POST /api/jobs/requests/:id/approve` | A person logged in themselves, who may change `jobs` and reach every extra area at its level     | `{ seen }`: starts it. 409 `numbers-changed`, `dry-run-failed` or `already-decided`                   |
| `POST /api/jobs/requests/:id/decline` | The same                                                                                         | Declines it, for good. Asking again makes a new one                                                   |

**To list or announce what waits**, a page reads `GET /api/jobs/requests`
(or `listRequests` with `mode: "approve"` for only the cards a viewer may
approve, and `mayApproveJob` in `utilities/schemas/jobs.ts` to check a
request's `areas`), each with its `title`, `areas`, who asked and its
`link`, and hears each one asked for or decided on the live kind
`job-requests` (`backend/live/`). The event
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

The page says how far the run had got (`howFar`, the review's `stopped`),
since that settles what approving it does:

| `stopped`          | What had happened                                                                                                  | What approving it does                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `nothing-done`     | It stopped at its check, before any of the job's own work                                                          | Starts it from the beginning, so the numbers are what it would do                                       |
| `nothing-finished` | It finished no step of its own. The one it was in may have sent or spent something before it failed or was cut off | Starts its work from the beginning, picking afresh, on top of whatever it did                           |
| `part-way`         | It finished a step of its own, at least                                                                            | Carries it on from there. The numbers are for starting it over, since nothing can say what's left of it |

**Only a failed check proves that a run did nothing.** A step that failed can
have mailed three letters first, and one that was cut off, by a crash or
someone canceling the run, isn't in the run's steps at all. So the page says
nothing was done for the first alone.

It takes a role that may change `jobs` and reach every extra area the job
declares, beside the route's own `workflows`, checked again against current
permissions. Anyone else is refused as starting it refuses them, 403
`not-permitted` or `read-only`, and no request is saved.

### From a route of the app's own

A route that starts a job starts it with `startJob` (`start.ts`), which
checks the job's declared `areas`, holds it when it needs approval, and
answers with the same link:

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

**`startJob` checks the job's declared `areas`, not `jobs`.** The route
checks its own area, so whoever may call it may start its job (or ask for
it) without needing `jobs`, as long as they also reach any extra `areas`
the job declares. Whoever approves it always needs `jobs` and the job's
`areas`. `startJob`'s refusal is `{ refused }`, with no `reason` beside it,
so a caller that reads `started.error.reason` itself doesn't typecheck
until it handles it; `notStarted` answers it with `refuseNotPermitted`.

`retryRun` (`retry.ts`) runs a stopped run again, and **checks both**: it's
handed any run, so a job's runs again only for someone who may change
`jobs` and reach the job's declared `areas`, whatever area the route is in.
`notRetried` (`backend/workflows/routes.ts`) answers whatever it refuses.
That one refusal is under `refused` rather than a `reason`, so a route that
reads the reasons itself doesn't typecheck until it handles it:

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
- One whose check can't be made, since the database or something else its dry
  run reads can't be reached until the step is out of tries, stops too. That
  says nothing of the numbers, so the page says it couldn't check, and never
  that they changed (`stopped_at_check`, `not-checked` or `changed`).

It has done nothing by then, so running it again asks for approval of what
it would do now. The step is `check-approval`, in the run's list of steps.

**The check doesn't hold everything**, so a job that reaches people or spends
has bounds of its own, below:

- **A run makes it once.** Its own work moves the numbers from then on, so one
  that goes on after a restart, or is run again, isn't checked again. That's
  so even of a run that finished none of its own steps, which picks afresh
  when it's run again: only the job's own bounds keep it to the new yes.
- **It compares what the page said.** One letter taken off the list as another
  comes in leaves every word and number the same, and the check passes.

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
- **`by` goes by when this app first kept the record**, a time the app or its
  own database set. An import that keeps another platform's date, often in
  `created_at`, can bring in tomorrow what's dated last year, and by that date
  it was there by the yes. A record with no time of the app's own has only
  `most` to hold it: it can take another's place, though never be one more.
- **Pick the whole list first, in a step that does nothing else**, then act on
  it. Always, even for a handful. A step that picks and acts picks again when
  it's cut off and runs again, and what it did the first time isn't recorded:
  with 5 websites approved, one cut off after reading 4 picks 5 others, and 9
  are read. A job that takes the next few until none are left does that at
  every turn, and counting what it has done doesn't help, since the count
  leaves out the step that was cut off.
- **Spend what was approved, never more.** Approved doesn't mean over the
  limit: a stopped run is asked about even when it costs a few cents. A job
  that takes a yes as leave to spend its whole `budget_dollars` spends $0.40
  where its page said $0.05. What it may spend is `approval.outside.cost`, or
  the budget its summary named, worked out the same way in `plan` and `run`.
- **Ask inside a step**, never beside one, and don't choose which steps run
  by it, since the answer changes when a stopped run is approved again.

A cleanup needs none of this.

### When nobody was asked

**Null means nobody had to be asked, not that anyone refused.** A job that
only sometimes needs approval, like one that costs little enough, starts with
null, and may do what the limit pays for. `mostFor` (`approval.ts`) says how
many that is, from the sum `outside` itself makes:

```typescript
// The one sum that `plan`, `outside` and `run` all go by
const costOf = (count: number) => count * PRICE_EACH

const most =
    approval === null
        ? mostFor(setting("job_approval_limit"), costOf)
        : approval.plan.changes
```

Don't divide the limit by the price. Dollars aren't exact in a computer's
arithmetic, so at $0.002 each `Math.floor(4.01 / 0.002)` is 2004, though 2005
cost no more than $4.01, and `Math.floor(1.15 / 0.002)` is 575, which comes to
a hair over $1.15 and would have needed a yes. If `outside` rounds its cost,
`costOf` rounds it the same way.

**Stopping on null is only for a job that always waits**, as the letters above
do: one whose `outside` says `reaches_people: true` or `cost: "unknown"`
whatever it finds. One that can come in under the limit starts with nobody
asked, stops because nobody was, and does the same each time it's started. So
what `run` insists on and what `outside` says have to agree.

### A job that does one of several things

A yes can be to something smaller than what the run then does. A job that
uses a phone number the app has, for nothing, or buys one when there's none,
can be approved for the first, and find the number gone. So **just before it
does the bigger thing, in the same step, it checks that this is covered**, by
the yes or, with nobody asked, by the limit:

```typescript
await context.step("get-number", async () => {
    const spare = await spareNumber(context.database)
    if (spare !== null) {
        return spare
    }
    const approval = await context.approval()
    const covered =
        approval === null
            ? setting("job_approval_limit")
            : approval.outside?.cost
    if (typeof covered !== "number" || PRICE_OF_A_NUMBER > covered) {
        throw new StopRun("Nobody has approved buying a number")
    }
    return await buyNumber()
})
```

That goes by the cost, which tells these two apart. Where nothing in the
approval does, have the input name which one it is (`{ buy: true }`), since
the input is what was approved.

## Writing one

A feature defines its jobs in its own `jobs.ts` with `defineJob`
(`define.ts`), and lists them in `app.ts`'s `APP_JOBS`, this app's own,
which `index.ts`'s `JOBS` takes after the template's, and which also
registers each one's workflow (`backend/workflows/index.ts`):

- **`name`**, in the route: never rename one that has shipped, since its
  runs are recorded under it (its workflow is `job-<name>`).
- **`description`**, for the person or Claude choosing it, saying what it
  takes.
- **`areas`**, optional extra permission areas beyond `jobs`, like
  `{ files: "write" }`: dry runs, reviews and reading requests require at
  least `read` in each listed area, and starting, approving, declining or
  retrying requires each area at its declared level. Leave it out when
  `jobs` alone is enough. `GET /api/jobs` exposes it beside each job.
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
