import { type Context, Hono } from "hono"
import { z } from "zod"
import { JOB_REQUEST_STATES, job_approval } from "@/utilities/schemas/jobs"
import {
    inBrowser,
    loggedIn,
    loggedInThemselves,
    permitted,
    refuseNotPermitted,
    whyJobNotPermitted
} from "../auth/logged-in"
import type { ApiEnvironment } from "../context"
import { described } from "../described"
import { failure, validated } from "../failures"
import { requestOrigin } from "../infra"
import { weigh } from "./approval"
import { approveRequest, type NotApproved } from "./approve"
import { declineRequest } from "./decline"
import { JOBS } from "./index"
import {
    answeredRequest,
    canReadRequest,
    findRequest,
    listRequests
} from "./read"
import { reviewRequest } from "./review"
import { doesNotFit, notStarted, startJob } from "./start"

// The jobs, under /api/jobs, for whoever's role may (`permitted("jobs")`):
// what there is, to whoever may read them, and starting one, a dry run
// first, to whoever may write them. Claude reaches them through the MCP's
// call_api as the person who let it in, and needs `act` to (logged-in.ts),
// since starting one, or planning it, is a POST. The run itself is a
// workflow's, which /api/workflows/runs/:id shows as it goes.
//
// One that reaches people, or costs more than the app's limit, is refused
// with a link instead (403 `needs-approval`), whoever asks, and starts only
// once a person presses Approve on the page the link opens (README.md,
// "Approval"): the request, under /api/jobs/requests.

const job_path = z.object({ name: z.string().max(100) })

const job_request = z.object({
    // What the job takes, checked by the job itself
    input: z.unknown().optional(),
    // Only what it would change, unless this says otherwise
    dry_run: z.boolean().default(true)
})

const request_path = z.object({ id: z.uuid() })

// Which requests a list answers: the ones waiting, unless it says
const requests_query = z
    .object({ state: z.enum(JOB_REQUEST_STATES).default("waiting") })
    .prefault({})

export const jobRoutes = new Hono<ApiEnvironment>()
    // Every job: its name, what it does, what it takes as JSON Schema, and any
    // extra permission areas it declares beyond `jobs`
    .get(
        "/jobs",
        described(
            "Every job: its name, what it does, what it takes as JSON Schema, and any extra permission areas it needs beyond jobs."
        ),
        permitted("jobs"),
        (context) =>
            context.json(
                {
                    jobs: JOBS.map(
                        ({ name, description, input_schema, areas }) => ({
                            name,
                            description,
                            input: input_schema,
                            areas
                        })
                    )
                },
                200
            )
    )

    // The jobs asked for that wait for a person's approval, newest first,
    // or those decided: what a page that lists them reads
    .get(
        "/jobs/requests",
        described(
            "The jobs asked for that wait for a person's approval, newest first, each with the link that opens it, or with `state` those approved or declined. Leaves out requests for jobs whose extra areas your role can't read."
        ),
        permitted("jobs"),
        validated("query", requests_query),
        async (context) => {
            const requests = await listRequests(context.var, {
                state: context.req.valid("query").state,
                origin: requestOrigin(context.req.url)
            })
            return context.json({ requests }, 200)
        }
    )

    // One request: what was asked, and what came of it, for whoever asked
    // for it, whatever their role, and anyone who may read the jobs, while
    // they can read every extra area the job declares
    .get(
        "/jobs/requests/:id",
        described(
            "A job asked for that needed a person's approval, by the request_id a refusal gave: whether it's waiting, approved or declined, and once it's approved, its run. Anyone may read what they asked for themselves while they can still read any extra areas the job lists."
        ),
        loggedIn,
        validated("param", request_path),
        async (context) => {
            const request = await findRequest(
                context.var.database,
                context.req.valid("param").id
            )
            const { permissions, user } = context.var
            if (
                request === undefined ||
                !canReadRequest(permissions, request, user.id)
            ) {
                return failure(context, 404, "not-found", NO_REQUEST)
            }
            return context.json(
                {
                    request: await answeredRequest(
                        context.var,
                        request,
                        requestOrigin(context.req.url)
                    )
                },
                200
            )
        }
    )

    // What the approval page shows, for a person who may review it: the dry
    // run of what was asked, worked out as it's read
    .get(
        "/jobs/requests/:id/review",
        described("A request's dry run, for the page that approves it."),
        permitted("jobs", "write"),
        inBrowser,
        loggedInThemselves,
        validated("param", request_path),
        async (context) => {
            const request = await findRequest(
                context.var.database,
                context.req.valid("param").id
            )
            if (request === undefined) {
                return failure(context, 404, "not-found", NO_REQUEST)
            }
            const reviewed = await reviewRequest(context.var, request)
            return reviewed.ok
                ? context.json({ review: reviewed.data }, 200)
                : refuseNotPermitted(context, reviewed.error.refused)
        }
    )

    // Approves a request, which starts exactly what was asked, once. Only a
    // person logged in themselves, whose role may start jobs
    .post(
        "/jobs/requests/:id/approve",
        described("Approves a request, which starts the job, once."),
        permitted("jobs"),
        inBrowser,
        loggedInThemselves,
        validated("param", request_path),
        validated("json", job_approval),
        async (context) => {
            const approved = await approveRequest(context.var, {
                id: context.req.valid("param").id,
                seen: context.req.valid("json").seen
            })
            return approved.ok
                ? context.json({ run_id: approved.data }, 200)
                : notDecided(context, approved.error)
        }
    )

    // Declines one, so it never starts
    .post(
        "/jobs/requests/:id/decline",
        described("Declines a request, so it never starts."),
        permitted("jobs"),
        inBrowser,
        loggedInThemselves,
        validated("param", request_path),
        async (context) => {
            const declined = await declineRequest(
                context.var,
                context.req.valid("param").id
            )
            return declined.ok
                ? context.json({ declined: true as const }, 200)
                : notDecided(context, declined.error)
        }
    )

    // A job's dry run, by default, which answers what it would change; or,
    // with `dry_run: false`, its start, which answers the run's id, or the
    // link that approves it
    .post(
        "/jobs/:name",
        described(
            "A job's dry run, by default, answering what it would change, what it would cost in US dollars, whether it reaches people, and whether it needs a person's approval; with `dry_run: false`, its start, answering the run's ID. A job that lists extra areas needs at least read of each for a dry run and its declared level to start. Show the person the dry run first. One that needs approval answers 403 needs-approval with a link: always give the person that link, in full, and tell them to open it and click Approve. That starts it, so don't ask again: GET /api/jobs/requests/:id says what came of it."
        ),
        permitted("jobs"),
        validated("param", job_path),
        validated("json", job_request),
        async (context) => {
            const { name } = context.req.valid("param")
            const { input = {}, dry_run } = context.req.valid("json")
            const job = JOBS.find((listed) => listed.name === name)
            if (job === undefined) {
                return failure(
                    context,
                    404,
                    "not-found",
                    "No job has that name"
                )
            }
            if (!dry_run) {
                const started = await startJob(context.var, {
                    job,
                    input,
                    origin: requestOrigin(context.req.url)
                })
                return started.ok
                    ? context.json(
                          { dry_run: false as const, run_id: started.data },
                          202
                      )
                    : notStarted(context, started.error)
            }
            const refused = whyJobNotPermitted(context.var, job, "plan")
            if (refused !== null) {
                return refuseNotPermitted(context, refused)
            }
            const prepared = job.prepare(input)
            if (!prepared.ok) {
                return doesNotFit(context, prepared.error)
            }
            const plan = await prepared.data.plan(context.var.database)
            const { outside, why } = await weigh(context.var, prepared.data, {
                job: name,
                input
            })
            return context.json(
                {
                    dry_run: true as const,
                    plan,
                    // Null when the job doesn't say, or couldn't
                    outside,
                    needs_approval: why !== null
                },
                200
            )
        }
    )

const NO_REQUEST = "There's no such request, or it isn't yours to see"

// Why a request wasn't approved or declined
function notDecided(context: Context, error: NotApproved) {
    if ("refused" in error) {
        return refuseNotPermitted(context, error.refused)
    }
    switch (error.reason) {
        case "not-found":
            return failure(context, 404, "not-found", NO_REQUEST)
        case "already-decided":
            return failure(
                context,
                409,
                "already-decided",
                `Someone has ${error.state} this already`
            )
        case "dry-run-failed":
            return failure(
                context,
                409,
                "dry-run-failed",
                `It can't start: ${error.problem}`
            )
        case "numbers-changed":
            return failure(
                context,
                409,
                "numbers-changed",
                "The numbers changed since you opened this. Look at the new ones, then approve it again."
            )
    }
}
