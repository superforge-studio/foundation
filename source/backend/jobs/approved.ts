import { eq, or, sql } from "drizzle-orm"
import { z } from "zod"
import type { Database } from "@/database"
import { job_requests } from "@/database/schema"
import { outside_answer } from "./approval"
import type { JobOutside, JobPlan } from "./define"

// What a person approved, for the run it started to keep to (README.md,
// "Keeping to what was approved"): the numbers the page showed them, saved
// with their yes (./approve.ts), and read back by the run itself
// (`context.approval()`, ./define.ts).

/** A person's yes to a run: when they gave it, and to what. */
export type JobApproval = {
    /**
     * When they pressed Approve, by the database's clock, just before the
     * numbers were worked out for the last time: whatever came in after it
     * wasn't on the page
     */
    at: Date
    /** The dry run they read */
    plan: JobPlan
    /** What it said it would do outside the app, null when it didn't say */
    outside: JobOutside | null
}

/** What the page showed, as `job_requests.approved_dry_run` keeps it. */
export const approved_dry_run = z.object({
    plan: z.object({ summary: z.string(), changes: z.number() }),
    outside: outside_answer.nullable()
}) satisfies z.ZodType<Omit<JobApproval, "at">>

/**
 * What a person approved this run for, the last time if it's been run
 * again, or null when nobody has: a job that needed no approval, or a run
 * that isn't one's. An approval from before the app kept the numbers with
 * it, 1.50.0, is nobody's either.
 */
export async function approvalOf(
    database: Database,
    run_id: string | undefined
): Promise<JobApproval | null> {
    if (run_id === undefined) {
        return null
    }
    // A stopped run goes back on its queue a moment before the yes to it is
    // saved (./approve.ts), so it can get here first. That request's row is
    // locked until it is, so this waits for it
    const requests = await database
        .select({
            state: job_requests.state,
            decided_at: job_requests.decided_at,
            approved_dry_run: job_requests.approved_dry_run
        })
        .from(job_requests)
        .where(requestsFor(run_id))
        .for("share")
    const approvals = requests.flatMap(
        ({ state, decided_at, approved_dry_run: shown }) =>
            state === "approved" && decided_at !== null && shown !== null
                ? [{ at: decided_at, ...approved_dry_run.parse(shown) }]
                : []
    )
    approvals.sort((one, other) => other.at.getTime() - one.at.getTime())
    return approvals[0] ?? null
}

/** The run approving a request for a new start makes, named for it. */
export function runOfRequest(request_id: string) {
    return `${RUN_OF_REQUEST}${request_id}`
}

const RUN_OF_REQUEST = "job-request-"

/**
 * Whether this run has ever been held for a person: started by approving
 * it, or asked for again and held, whatever came of that.
 */
export async function wasHeld(database: Database, run_id: string) {
    if (run_id.startsWith(RUN_OF_REQUEST)) {
        return true
    }
    const [request] = await database
        .select({ id: job_requests.id })
        .from(job_requests)
        .where(requestsFor(run_id))
        .limit(1)
    return request !== undefined
}

// The requests about a run: the one that started it, and each to run it
// again
function requestsFor(run_id: string) {
    return or(
        eq(job_requests.run_id, run_id),
        eq(job_requests.retry_of, run_id)
    )
}

const clock_row = z.object({ now: z.coerce.date() })

/** Now, by the database's clock, to the millisecond, never later than it. */
export async function databaseNow(database: Database) {
    const { rows } = await database.execute(sql`select now() as now`)
    return clock_row.parse(rows[0]).now
}
