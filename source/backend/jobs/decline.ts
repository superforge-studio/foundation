import { and, eq } from "drizzle-orm"
import { job_requests } from "@/database/schema"
import { now } from "@/database/time"
import {
    type NotPermitted,
    type PermissionVariables,
    whyJobNotPermitted,
    whyNotPermitted
} from "../auth/logged-in"
import { announce } from "../live/announce"
import type { NotApproved } from "./approve"
import { JOBS } from "./index"
import { findRequest } from "./read"
import type { JobVariables } from "./start"

/**
 * Declines the request at `id` as whoever's asking, so it never starts:
 * asking for the same thing again makes a new one. Refuses before modifying
 * anything if the caller lacks `jobs: "write"` or any extra area the job
 * declares. One someone has decided already stays as they decided it.
 */
export async function declineRequest(
    variables: Pick<JobVariables, "database" | "user"> & PermissionVariables,
    id: string
): AsyncOperationResult<
    null,
    Extract<
        NotApproved,
        { reason: "not-found" | "already-decided" } | { refused: NotPermitted }
    >
> {
    const { database, user } = variables
    const existing = await findRequest(database, id)
    if (existing === undefined) {
        return { ok: false, error: { reason: "not-found" } }
    }
    const job = JOBS.find((listed) => listed.name === existing.job)
    const refused =
        whyNotPermitted(variables, "jobs", "write") ??
        (job === undefined ? null : whyJobNotPermitted(variables, job, "start"))
    if (refused !== null) {
        return { ok: false, error: { refused } }
    }
    const declined = await database.transaction(async (transaction) => {
        const [row] = await transaction
            .update(job_requests)
            .set({ state: "declined", decided_by: user.id, decided_at: now })
            .where(
                and(eq(job_requests.id, id), eq(job_requests.state, "waiting"))
            )
            .returning({ job: job_requests.job })
        if (row !== undefined) {
            await announce(transaction, { kind: "job-requests", id })
        }
        return row
    })
    if (declined !== undefined) {
        console.info("A job was declined", {
            request_id: id,
            job: declined.job,
            user_id: user.id,
            user_email: user.email
        })
        return { ok: true, data: null }
    }
    const request = await findRequest(database, id)
    return {
        ok: false,
        error:
            request === undefined
                ? { reason: "not-found" }
                : { reason: "already-decided", state: request.state }
    }
}
