import { mutationOptions, queryOptions } from "@tanstack/react-query"
import type { InferResponseType } from "hono/client"
import { client } from "@/backend/client"
import { FailedRequest, readFailure } from "./failures"

// The team (backend/users/routes.ts), for Settings' Team in the admin,
// which whoever may read the team sees

/** Someone on the team, or once on it, as the API answers them. */
export type Person = InferResponseType<
    typeof client.api.users.$get,
    200
>["users"][number]

/** The team, and those taken off it, newest first: GET /api/users. */
export const usersQuery = queryOptions({
    queryKey: ["users"],
    queryFn: async () => {
        const response = await client.api.users.$get()
        if (response.status === 200) {
            return (await response.json()).users
        } else {
            throw new FailedRequest(await readFailure(response))
        }
    }
})

/** A login link made for someone on the team, and when it stops working. */
export type MadeLoginLink = InferResponseType<
    (typeof client.api.users)[":slug"]["login-links"]["$post"],
    200
>

/**
 * Making someone on the team a login link, to text them, which lands on
 * `to`: POST /api/users/:slug/login-links. The link is shown once, so
 * nothing keeps it once the panel that asked for it has closed (`gcTime`).
 */
export const makeLoginLink = mutationOptions({
    mutationKey: ["users", "login-links"],
    gcTime: 0,
    mutationFn: async ({
        slug,
        to
    }: {
        slug: string
        to: string
    }): Promise<MadeLoginLink> => {
        const response = await client.api.users[":slug"]["login-links"].$post({
            param: { slug },
            json: { to }
        })
        if (response.status === 200) {
            return await response.json()
        } else {
            throw new FailedRequest(await readFailure(response))
        }
    }
})
