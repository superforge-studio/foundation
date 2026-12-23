import { mutationOptions, queryOptions } from "@tanstack/react-query"
import type { InferResponseType } from "hono/client"
import { client } from "@/backend/client"
import { FailedRequest, failureOf, readFailure } from "./failures"

// The jobs asked for that need a person's approval (backend/jobs/): one
// request, its dry run, and approving or declining it, for the page its
// link opens (routes/admin/approve.$request_id.tsx)

/** What every query of a request starts with, read again as one changes. */
export const JOB_REQUESTS_KEY = ["job-requests"] as const

/** A request, as the API answers it. */
export type JobRequestShown = InferResponseType<
    (typeof client.api.jobs.requests)[":id"]["$get"],
    200
>["request"]

/** A request's dry run, or why there's nothing to approve. */
export type JobReviewShown = InferResponseType<
    (typeof client.api.jobs.requests)[":id"]["review"]["$get"],
    200
>["review"]

/** One request, and what came of it: GET /api/jobs/requests/:id. */
export function jobRequestQuery(id: string) {
    return queryOptions({
        queryKey: [...JOB_REQUESTS_KEY, id],
        queryFn: async () => {
            const response = await client.api.jobs.requests[":id"].$get({
                param: { id }
            })
            if (response.status === 200) {
                return (await response.json()).request
            } else {
                throw new FailedRequest(await readFailure(response))
            }
        },
        // Asked again only when the server didn't answer: a request that
        // isn't there says so at once
        retry: (failures, error) =>
            failures < 3 && failureOf(error).reason === "unavailable"
    })
}

/**
 * Its dry run: GET /api/jobs/requests/:id/review. Under a key of its own,
 * read once as the page opens and again only when it asks, so the numbers
 * someone is reading never change under them unsaid: approving checks them
 * against the newest.
 */
export function jobReviewQuery(id: string) {
    return queryOptions({
        queryKey: ["job-review", id],
        queryFn: async () => {
            const response = await client.api.jobs.requests[":id"].review.$get({
                param: { id }
            })
            if (response.status === 200) {
                return (await response.json()).review
            } else {
                throw new FailedRequest(await readFailure(response))
            }
        },
        // A dry run reads the business's data, so it's worked out when it's
        // needed, never again for a tab coming back into view
        gcTime: 0,
        staleTime: Number.POSITIVE_INFINITY,
        retry: false
    })
}

/** Approving one, on the numbers named `seen`, which starts it. */
export const approveJobRequest = mutationOptions({
    mutationKey: ["job-requests", "approve"],
    mutationFn: async ({ id, seen }: { id: string; seen: string }) => {
        const response = await client.api.jobs.requests[":id"].approve.$post({
            param: { id },
            json: { seen }
        })
        if (response.status === 200) {
            return (await response.json()).run_id
        } else {
            throw new FailedRequest(await readFailure(response))
        }
    }
})

/** Declining one, so it never starts. */
export const declineJobRequest = mutationOptions({
    mutationKey: ["job-requests", "decline"],
    mutationFn: async ({ id }: { id: string }) => {
        const response = await client.api.jobs.requests[":id"].decline.$post({
            param: { id }
        })
        if (response.status === 200) {
            return null
        } else {
            throw new FailedRequest(await readFailure(response))
        }
    }
})
