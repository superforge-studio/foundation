import { z } from "zod"
import {
    type AreaRequirements,
    allows,
    allowsAreas,
    type Permissions
} from "@/utilities/permissions"

// What a job that needs a person's approval is asked for with, and
// answered, checked the same by the approval page and by the routes under
// /api/jobs/requests (backend/jobs/)

/**
 * Where a request for a job stands: waiting for a person, approved, which
 * started it, or declined, which never does. The list
 * `job_requests.state`'s check is made from.
 */
export const JOB_REQUEST_STATES = ["waiting", "approved", "declined"] as const

export type JobRequestState = (typeof JOB_REQUEST_STATES)[number]

/**
 * How whoever asked was logged in: a browser's session, a connected app
 * like Claude, or an API token. The list `job_requests.asked_with`'s check
 * is made from, and the same words as `LoggedInWith`
 * (backend/auth/logged-in.ts).
 */
export const JOB_ASKED_WITH = ["session", "agent", "token"] as const

/** A request's own page in the admin, where a person approves it. */
export function approvalPath(request_id: string) {
    return `/admin/approve/${request_id}`
}

/**
 * Whether `permissions` allow approving or declining a job with these extra
 * `areas`: `jobs: "write"` and every declared area at its declared level.
 */
export function mayApproveJob(
    permissions: Permissions,
    areas: AreaRequirements = {}
) {
    return (
        allows(permissions, "jobs", "write") &&
        allowsAreas(permissions, areas, "declared")
    )
}

/**
 * What approving takes: `seen`, what names the numbers the person was
 * looking at as they pressed Approve, as the dry run on the page answered
 * it, so nothing starts on numbers nobody has seen.
 */
export const job_approval = z.object({ seen: z.string().min(1).max(200) })
