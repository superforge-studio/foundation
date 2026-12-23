import { and, eq } from "drizzle-orm"
import { job_requests } from "@/database/schema"
import { now } from "@/database/time"
import { announce } from "../live/announce"
import type { NotApproved } from "./approve"
import { findRequest } from "./read"
import type { JobVariables } from "./start"

/**
 * Declines the request at `id` as whoever's asking, so it never starts:
 * asking for the same thing again makes a new one. One someone has decided
 * already stays as they decided it.
 */
export async function declineRequest(
    { database, user }: Pick<JobVariables, "database" | "user">,
    id: string
): AsyncOperationResult<
    null,
    Extract<NotApproved, { reason: "not-found" | "already-decided" }>
> {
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
