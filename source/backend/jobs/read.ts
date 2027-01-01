import { and, desc, eq, inArray, notInArray } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import type { Database } from "@/database"
import { api_tokens, job_requests, users } from "@/database/schema"
import { allows, allowsAreas, type Permissions } from "@/utilities/permissions"
import { type JobRequestState, mayApproveJob } from "@/utilities/schemas/jobs"
import type { ApiEnvironment } from "../context"
import { stoppedAtCheck } from "./again"
import { approvalLink } from "./ask"
import { NO_AREAS } from "./define"
import { JOBS } from "./index"

// Reading the jobs asked for that need a person's approval
// (./ask.ts): one, for whoever asked and the page that approves it, and
// those waiting, for whatever lists what needs someone.

/** A request, as its row has it. */
export type JobRequest = typeof job_requests.$inferSelect

/** The most requests a list answers, newest first. */
export const MOST_REQUESTS = 100

/** The request with this ID, or undefined when there's none. */
export async function findRequest(database: Database, id: string) {
    const [request] = await database
        .select()
        .from(job_requests)
        .where(eq(job_requests.id, id))
    return request
}

/** Whether this person asked for it, first or while it waited. */
export function askedFor(request: JobRequest, user_id: string) {
    return (
        request.asked_by === user_id || request.also_asked_by.includes(user_id)
    )
}

/**
 * Whether `permissions` allow reading `request`: the viewer must reach at
 * least `read` in every extra area the job declares, and either read `jobs`
 * or have asked for this request themselves.
 */
export function canReadRequest(
    permissions: Permissions,
    request: JobRequest,
    user_id: string
) {
    const job = JOBS.find((listed) => listed.name === request.job)
    const areas_ok =
        job === undefined || allowsAreas(permissions, job.areas, "read")
    return (
        areas_ok &&
        (allows(permissions, "jobs", "read") || askedFor(request, user_id))
    )
}

/**
 * The latest requests in this state, newest first: what's waiting for
 * someone, for a page that lists it. Leaves out requests for jobs whose
 * declared areas the caller cannot read (or, with `mode: "approve"`, cannot
 * approve).
 */
export async function listRequests(
    variables: Pick<ApiEnvironment["Variables"], "database" | "workflows"> & {
        permissions: Permissions
    },
    {
        state,
        origin,
        mode = "read"
    }: {
        state: JobRequestState
        origin: string
        mode?: "read" | "approve"
    }
) {
    const { permissions } = variables
    if (!allows(permissions, "jobs", mode === "approve" ? "write" : "read")) {
        return []
    }
    const hidden = JOBS.filter((job) =>
        mode === "approve"
            ? !mayApproveJob(permissions, job.areas)
            : !allowsAreas(permissions, job.areas, "read")
    ).map((job) => job.name)
    const rows = await variables.database
        .select()
        .from(job_requests)
        .where(
            hidden.length === 0
                ? eq(job_requests.state, state)
                : and(
                      eq(job_requests.state, state),
                      notInArray(job_requests.job, hidden)
                  )
        )
        .orderBy(desc(job_requests.asked_at))
        .limit(MOST_REQUESTS)
    return await answeredRequests(variables, rows, origin)
}

/**
 * Requests as the API answers them: what was asked, in the job's own
 * words, by whom and with what, the link that opens each, who decided it,
 * and, once it's approved, its run and where that's got to.
 */
export async function answeredRequests(
    {
        database,
        workflows
    }: Pick<ApiEnvironment["Variables"], "database" | "workflows">,
    requests: JobRequest[],
    origin: string
) {
    if (requests.length === 0) {
        return []
    }
    const asker = alias(users, "asker")
    const decider = alias(users, "decider")
    // Each one's people, and the API token that asked, if one did and it's
    // still there. A connected app's name is Infra's, so it isn't here
    const people = await database
        .select({
            id: job_requests.id,
            asked_by: { id: asker.id, name: asker.name, email: asker.email },
            decided_by: {
                id: decider.id,
                name: decider.name,
                email: decider.email
            }
        })
        .from(job_requests)
        .leftJoin(asker, eq(asker.id, job_requests.asked_by))
        .leftJoin(decider, eq(decider.id, job_requests.decided_by))
        .where(
            inArray(
                job_requests.id,
                requests.map(({ id }) => id)
            )
        )
    const token_ids = requests.flatMap(({ asked_with, credential_id }) =>
        asked_with === "token" && credential_id !== null ? [credential_id] : []
    )
    const tokens =
        token_ids.length === 0
            ? []
            : await database
                  .select({ id: api_tokens.id, name: api_tokens.name })
                  .from(api_tokens)
                  .where(inArray(api_tokens.id, token_ids))
    return await Promise.all(
        requests.map(async (request) => {
            const job = JOBS.find((listed) => listed.name === request.job)
            const each = people.find(({ id }) => id === request.id)
            const run =
                request.run_id === null
                    ? null
                    : await workflows.run(request.run_id)
            return {
                id: request.id,
                state: request.state,
                job: request.job,
                areas: job?.areas ?? NO_AREAS,
                title: job?.title(request.input) ?? request.job,
                // Whatever JSON it was: typed as nothing in particular
                input: request.input as unknown,
                retry_of: request.retry_of,
                asked_by: each?.asked_by ?? null,
                asked_with: request.asked_with,
                // The API token's name, when one asked
                token_name:
                    tokens.find(({ id }) => id === request.credential_id)
                        ?.name ?? null,
                // Whether a browser asked that was logged in with a link a
                // connected app or an API token made
                with_made_link:
                    request.asked_with === "session" &&
                    request.credential_id !== null,
                asked_at: request.asked_at,
                decided_by: each?.decided_by ?? null,
                decided_at: request.decided_at,
                // What approving it started, and where that's got to
                run:
                    run === null
                        ? null
                        : {
                              id: run.id,
                              status: run.status,
                              // Why it stopped before it did anything, null
                              // when it didn't: what it would do had
                              // `changed` by the time it started, or that was
                              // `not-checked`, since the check couldn't be made
                              stopped_at_check: stoppedAtCheck(run)
                          },
                run_id: request.run_id,
                link: approvalLink(origin, request)
            }
        })
    )
}

/** One request, as the API answers it (`answeredRequests`). */
export async function answeredRequest(
    variables: Pick<ApiEnvironment["Variables"], "database" | "workflows">,
    request: JobRequest,
    origin: string
) {
    const [answered] = await answeredRequests(variables, [request], origin)
    if (answered === undefined) {
        throw new Error("A request wasn't answered")
    }
    return answered
}
