import { isDeepStrictEqual } from "node:util"
import { and, desc, eq, isNull, sql } from "drizzle-orm"
import { z } from "zod"
import type { Database } from "@/database"
import { job_requests } from "@/database/schema"
import { approvalPath } from "@/utilities/schemas/jobs"
import { isStorableJson } from "@/utilities/schemas/text"
import type { RequestSession } from "../auth/logged-in"
import type { ApiEnvironment } from "../context"
import { announce } from "../live/announce"
import { queueEvent } from "../workflows/queue"
import type { Job } from "./define"
import type { JobRequest } from "./read"

// Asking for a person's approval (README.md, "Approval"): what was asked
// is saved exactly as it came, and whoever asked gets the link to the page
// that approves it. The link is only ever made here, from a request that's
// saved, and `needsApproval` (../failures.ts) takes nothing else.

// A link to a request's own page, which only `approvalLink` makes
const approval_link = z.url().brand("ApprovalLink")

export type ApprovalLink = z.infer<typeof approval_link>

/** The whole address of the page that approves this request. */
export function approvalLink(origin: string, request: Pick<JobRequest, "id">) {
    return approval_link.parse(`${origin}${approvalPath(request.id)}`)
}

/** A request that's saved and waiting, as its asker is refused with. */
export type HeldJob = {
    request_id: string
    link: ApprovalLink
    /** Why it needs approval, in words that follow "because", if it still does */
    why: string | null
}

/** Whoever's asking, as the login middleware found them. */
export type Asker = {
    user: { id: string; email: string }
    logged_in_with: "session" | "agent" | "token"
    credential_id: string | null
    session: Pick<RequestSession, "made_through">
}

/** What was asked: a job with its input, or one of its stopped runs again. */
export type Asked = {
    job: Job
    input: unknown
    /** The stopped run to run again, or null for a new start */
    retry_of: string | null
}

/**
 * The request already waiting for exactly this, whoever asked for it, if
 * there is one: the same run again, or the same job with input its schema
 * reads as the same.
 */
export async function waitingFor(
    database: Database,
    { job, input, retry_of }: Asked
): Promise<JobRequest | undefined> {
    const waiting = await database
        .select()
        .from(job_requests)
        .where(
            and(
                eq(job_requests.state, "waiting"),
                eq(job_requests.job, job.name),
                retry_of === null
                    ? isNull(job_requests.retry_of)
                    : eq(job_requests.retry_of, retry_of)
            )
        )
        .orderBy(desc(job_requests.asked_at))
    return retry_of === null
        ? waiting.find((request) =>
              isDeepStrictEqual(asRead(job, request.input), asRead(job, input))
          )
        : waiting[0]
}

// A job's input as its schema reads it, so one that leaves out a default
// is the same as one that spells it out
function asRead(job: Job, input: unknown) {
    const prepared = job.prepare(input)
    return prepared.ok ? prepared.data.input : input
}

/**
 * Saves what was asked, for a person to approve, and answers it with its
 * link: the request already waiting for the same thing, when there is one,
 * so asking twice never makes two. It starts nothing, and nothing else
 * ever will but someone pressing Approve (./approve.ts).
 */
export async function askApproval(
    { database }: Pick<ApiEnvironment["Variables"], "database">,
    asked: Asked,
    {
        asker,
        origin,
        why
    }: {
        asker: Asker
        /** Where the app was reached, which the link goes back to */
        origin: string
        why: string | null
    }
): Promise<HeldJob> {
    const { job, input, retry_of } = asked
    const request = await database.transaction(async (transaction) => {
        // One ask for a job at a time, so two for the same thing at once
        // find one request
        await transaction.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`job_requests:${job.name}`}))`
        )
        const waiting = await waitingFor(transaction, asked)
        if (waiting !== undefined) {
            await rememberAsker(transaction, waiting, asker.user.id)
            return waiting
        }
        const [saved] = await transaction
            .insert(job_requests)
            .values({
                job: job.name,
                input: isStorableJson(input) ? input : null,
                retry_of,
                asked_by: asker.user.id,
                asked_with: asker.logged_in_with,
                credential_id: asker.credential_id ?? asker.session.made_through
            })
            .returning()
        if (saved === undefined) {
            throw new Error("What was asked wasn't saved")
        }
        await announce(transaction, { kind: "job-requests", id: saved.id })
        await queueEvent(
            transaction,
            "job-request-asked",
            { request_id: saved.id },
            { id: saved.id }
        )
        console.info("A job waits for a person's approval", {
            request_id: saved.id,
            job: job.name,
            input,
            retry_of,
            why,
            user_id: asker.user.id,
            user_email: asker.user.email,
            by: asker.logged_in_with
        })
        return saved
    })
    return {
        request_id: request.id,
        link: approvalLink(origin, request),
        why
    }
}

// Lets someone else who asked for the same read what came of it too
async function rememberAsker(
    transaction: Database,
    request: JobRequest,
    user_id: string
) {
    if (
        request.asked_by !== user_id &&
        !request.also_asked_by.includes(user_id)
    ) {
        await transaction
            .update(job_requests)
            .set({
                also_asked_by: sql`array_append(${job_requests.also_asked_by}, ${user_id}::uuid)`
            })
            .where(eq(job_requests.id, request.id))
    }
}
