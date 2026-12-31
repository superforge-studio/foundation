import {
    hashKey,
    matchQuery,
    mutationOptions,
    type QueryClient,
    queryOptions,
    useQuery
} from "@tanstack/react-query"
import { useHydrated } from "@tanstack/react-router"
import type { InferResponseType } from "hono/client"
import { createContext, useContext } from "react"
import { z } from "zod"
import { client } from "@/backend/client"
import { turnOffPush } from "@/frontend/notifications/push"
import { LEVELS, type Permissions } from "@/utilities/permissions"
import type { LoginProof } from "@/utilities/schemas/auth"
import { FailedRequest, readFailure } from "./failures"

// Who's logged in, what they may do, and logging in and out
// (backend/auth/routes.ts): Infra emails a six-digit code and a link, and
// the API keeps the session in a cookie the page never sees.

/**
 * What the API answers when asked who's logged in: one of the team, with
 * what they may do in each area of the app, or null for each, and
 * whatever else the app says of whoever else logs in
 * (backend/auth/others.ts).
 */
export type SessionAnswer = InferResponseType<
    typeof client.api.auth.session.$get,
    200
>

/** Who's logged in, as the API answers them: one of the team. */
export type SessionUser = NonNullable<SessionAnswer["user"]>

// A proxy can answer a failed request with a successful status. Require
// the parts that identify a team member and their access.
const session_access = z.object({
    user: z.object({ id: z.string().min(1), role: z.string() }).nullable(),
    permissions: z.record(z.string(), z.enum(LEVELS)).nullable()
})

/**
 * Who's logged in: GET /api/auth/session, as it answered, or null once
 * this browser has logged out. `useSession()` reads the team member from
 * it, and whatever else the app answers there is read from it too.
 */
export const sessionQuery = queryOptions({
    queryKey: ["session"],
    // An offline check must reach the retry screen, even on the first load.
    networkMode: "always",
    refetchOnReconnect: true,
    retry: false,
    queryFn: async ({
        client: cache,
        queryKey,
        signal
    }): Promise<SessionAnswer | null> => {
        const response = await client.api.auth.session.$get(
            {},
            { init: { signal } }
        )
        let answer: SessionAnswer | null
        if (response.ok) {
            answer = await response.json()
            if (!session_access.safeParse(answer).success) {
                throw new Error("The server didn't confirm the login")
            }
        } else if ([401, 403].includes(response.status)) {
            answer = null
        } else {
            throw new FailedRequest(await readFailure(response))
        }
        // Expiry or a change of account or access in another tab must
        // discard the previous person's cached answers as logout does.
        const previous = cache.getQueryData<SessionAnswer | null>(queryKey)
        if (
            !signal.aborted &&
            previous?.user &&
            sessionKey(previous) !== sessionKey(answer)
        ) {
            forgetOtherQueries(cache)
        }
        return answer
    }
})

/** A draft belongs to just one person with the same access. */
export function sessionKey(
    answer: Pick<SessionAnswer, "user" | "permissions"> | null
) {
    return hashKey([answer?.user?.id, answer?.user?.role, answer?.permissions])
}

function forgetOtherQueries(cache: QueryClient) {
    const session = { queryKey: sessionQuery.queryKey, exact: true }
    cache.removeQueries({
        predicate: (query) => !matchQuery(session, query)
    })
}

export type Session =
    | { status: "loading" }
    | { status: "logged-out" }
    | { status: "unavailable"; retry: () => void; retrying: boolean }
    | LoggedInSession

export type LoggedInSession = {
    status: "logged-in"
    user: SessionUser
    permissions: Permissions
}

// Within the admin, read the frame's answer. It hides the entire screen
// together on a failed check so individual editors don't unmount first.
export const FrameSession = createContext<LoggedInSession | null>(null)

/**
 * Which of the team is logged in, for any component. A prerendered page is
 * drawn for a visitor, so it's "loading" until the browser asks, and on
 * any render that hydrates that page, whatever the browser knows by then:
 * React hydrates a route's part of the page in a pass of its own, after
 * the root's, whose toolbar may have its answer already, and a page drawn
 * logged in over a visitor's HTML doesn't match it. Treat "loading" like a
 * visitor, and hide only what would jump. Anyone who isn't one of the team
 * is "logged-out" here. A check that got no answer is "unavailable",
 * even if an earlier check had found someone logged in. If the last answer
 * was no one, it's still "logged-out": there's nothing to hide, and the
 * login form keeps the code they're typing.
 */
export function useSession(): Session {
    const frame = useContext(FrameSession)
    const session = useQuery({
        ...sessionQuery,
        enabled: frame === null,
        subscribed: frame === null
    })
    // False while React draws over the HTML the server drew, and true from
    // then on, for anything drawn after it too
    const hydrated = useHydrated()
    const unavailable: Session = {
        status: "unavailable",
        retry: () => void session.refetch({ cancelRefetch: false }),
        retrying: session.isFetching
    }
    if (frame !== null) {
        return frame
    } else if (!hydrated) {
        return { status: "loading" }
    } else if (session.data === undefined) {
        return session.errorUpdateCount > 0
            ? unavailable
            : { status: "loading" }
    } else if (
        session.data === null ||
        session.data.user === null ||
        session.data.permissions === null
    ) {
        return { status: "logged-out" }
    } else if (session.isError) {
        return unavailable
    } else {
        return {
            status: "logged-in",
            user: session.data.user,
            permissions: session.data.permissions
        }
    }
}

/**
 * A login email that went out: the address as the API keeps it, which
 * the code goes with, whether the email holds a link, and, from a dev
 * server, which emails nothing, the code and the link it would hold.
 */
export type SentLogin = InferResponseType<
    typeof client.api.auth.start.$post,
    200
>

/**
 * Emailing a login code and link, which lands on `to`, a page of the app's
 * own (`ownPath`), or on the admin.
 */
export const startLogin = mutationOptions({
    mutationKey: ["auth", "start"],
    mutationFn: async (input: {
        email: string
        to?: string
    }): Promise<SentLogin> => {
        const response = await client.api.auth.start.$post({ json: input })
        if (response.status === 200) {
            return await response.json()
        } else {
            throw new FailedRequest(await readFailure(response))
        }
    }
})

/**
 * Whoever a login logged in, as the API answers them: one of the team, or
 * whoever else the app lets in (backend/auth/others.ts).
 */
export type Verified = InferResponseType<
    typeof client.api.auth.verify.$post,
    200
>

/** Logging in with the code from the email, or its link's token. */
export const verifyLogin = mutationOptions({
    mutationKey: ["auth", "verify"],
    mutationFn: async (input: LoginProof): Promise<Verified> => {
        const response = await client.api.auth.verify.$post({ json: input })
        if (response.status === 200) {
            return await response.json()
        } else {
            throw new FailedRequest(await readFailure(response))
        }
    },
    onSuccess: async (_verified, _input, _result, context) => {
        // A session fetched before this login, and answered after it,
        // would put the visitor back; and who's logged in is asked again,
        // rather than worked out here, since the app may say more of them
        // than this answer does
        const session = { queryKey: sessionQuery.queryKey, exact: true }
        await context.client.cancelQueries(session)
        // A visitor's answer goes first, so if this check fails the page
        // offers Retry, not the code just used. Another person's stays, for
        // the check to forget what this browser held for them
        const asked = context.client.getQueryCache().find(session)
        if (!context.client.getQueryData(sessionQuery.queryKey)?.user) {
            asked?.setState({ data: undefined, status: "pending" })
        }
        await context.client.refetchQueries(session)
    }
})

// How long logging out waits for notifications to go off, at most
const TURNING_OFF_MS = 3_000

/**
 * Logging out, which forgets everything this browser held for the user:
 * notifications go off in it first, while the session can still say
 * which browser is theirs, so no one gets them in a browser they've left
 * (frontend/notifications/), never holding the logout up for long.
 */
export const logOut = mutationOptions({
    mutationKey: ["auth", "logout"],
    // An offline logout must fail rather than pause silently in the background.
    networkMode: "always",
    mutationFn: async () => {
        await Promise.race([
            turnOffPush(),
            new Promise((resolve) => setTimeout(resolve, TURNING_OFF_MS))
        ])
        const response = await client.api.auth.logout.$post()
        if (response.ok) {
            return null
        } else {
            throw new FailedRequest(await readFailure(response))
        }
    },
    onSuccess: async (_data, _input, _result, context) => {
        // Who's logged in is set to no one, never removed: a screen watching
        // a query that's removed is never told, so the admin's frame would
        // go on drawing the user. Set, it draws the way in, and the screens
        // behind login go with it. A session fetched before this logout,
        // and answered after it, would put the user back
        const session = { queryKey: sessionQuery.queryKey, exact: true }
        await context.client.cancelQueries(session)
        context.client.setQueryData(sessionQuery.queryKey, null)
        // Then everything else goes, with anything still being fetched for
        // them, whose answer is dropped when it comes
        forgetOtherQueries(context.client)
    }
})
