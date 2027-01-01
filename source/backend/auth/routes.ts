import { type Context, Hono } from "hono"
import { login_start, login_verify } from "@/utilities/schemas/auth"
import type { ApiEnvironment } from "../context"
import { described } from "../described"
import { answerFailure, failure, validated } from "../failures"
import { countAttempt, networkKey } from "../rate-limits/count"
import { about } from "../request-facts"
import { keptVisitorId, markTeam } from "../visits/cookies"
import { markTeamVisits } from "../visits/team"
import { listedByEmail, permissionsOf } from "./access"
import { OTHERS } from "./app"
import {
    clearSessionCookie,
    maybeLoggedIn,
    sessionToken,
    setSessionCookie
} from "./logged-in"
import { logIn, mayLogIn } from "./login"
import { NOT_LISTED } from "./others"
import { endSession } from "./sessions"
import { appOrigin, visitorBrowser, visitorIp } from "./visitor"

// What the page says when Infra can't be asked: the reason the route
// answers. Why, in Infra's words or its package's, goes to the logs, and
// to the business's own people (`forTheTeam`)
const UNAVAILABLE = "Login isn't working right now. Try again soon."

// The longest link Infra takes to put in an email
const LONGEST_LINK = 2048

// Where a login email's link lands: this app's /login, and from there `to`,
// the page they were opening, a path of this app's own (`own_path`), which
// /login checks again. One too long for a link, once it's escaped, is left
// out, so logging in still works, and lands on the admin
function loginPage(context: Context, to: string | undefined) {
    const page = `${appOrigin(context)}/login`
    if (to === undefined) {
        return page
    }
    const back = `${page}?${new URLSearchParams({ to })}`
    return back.length > LONGEST_LINK ? page : back
}

/**
 * Logging in, under /api/auth, with no password: Infra emails a six-digit
 * code and a link, and says whose email the code or the link is when the
 * visitor brings one back (backend/infra/). Only the team logs in, as
 * ./app.ts lists them, and the app keeps their user and their session,
 * unless the app gives someone else a way in (./others.ts), who's asked
 * only of an address the team doesn't have. Starting and verifying take JSON, which a form on another site
 * can't send; logging out takes no body, and the API refuses a request
 * another origin's page sends (`refuseOtherSites` in index.ts). The cookie is SameSite=Lax, so
 * another site's page can't act as anyone (logged-in.ts).
 */
export const authRoutes = new Hono<ApiEnvironment>()
    // Who's logged in, and what they may do in each area, or null for a
    // visitor: what every page asks, so the dashboard leaves out what
    // someone can't use; and whatever else the app says of whoever else
    // logs in (./others.ts)
    .get(
        "/auth/session",
        described(
            "Who's logged in, their effective permissions in each area, and the granted connection or token scopes."
        ),
        maybeLoggedIn,
        async (context) =>
            context.json(
                {
                    user: context.var.user,
                    permissions: context.var.permissions,
                    scopes: context.var.scopes,
                    ...(await OTHERS.session(context))
                },
                200
            )
    )

    // Emails the code, and a link to this app's /login when this is one of
    // the project's domains, which lands on the page they were opening
    // (`to`), as the code typed there does. In a dev server, which emails nothing, the
    // answer holds the code and the link for the page to show. Anyone not
    // on the team, whom nothing else lets in either, is refused before
    // Infra is asked, so nothing is emailed to them. Each start is counted
    // first, per network, so no one can walk a list of addresses to learn
    // who's on the team (429 `too-many`).
    .post("/auth/start", validated("json", login_start), async (context) => {
        const { email, to } = context.req.valid("json")
        about(context, { email })
        const counted = await countAttempt(context.var.database, {
            bucket: "login-start",
            key: networkKey(visitorIp(context)),
            most: LOGIN_STARTS_AN_HOUR
        })
        if (!counted.ok) {
            const { count, retry_after } = counted.error
            context.header("Retry-After", String(retry_after))
            // The first past it is logged, and the rest of its hour's
            // aren't, so a script can't fill the logs with them
            const answer =
                count === LOGIN_STARTS_AN_HOUR + 1 ? failure : answerFailure
            return answer(
                context,
                429,
                "too-many",
                "Too many logins from here for now",
                { retry_after }
            )
        }
        if (
            !mayLogIn(context.var.access, email) &&
            !(await OTHERS.mayLogIn(context, email))
        ) {
            return failure(context, 403, "not-listed", NOT_LISTED)
        }
        const started = await context.var.infra.startLogin({
            channel: "email",
            address: email,
            ip: visitorIp(context),
            link_to: loginPage(context, to)
        })
        if (started.ok) {
            const { test, address, with_link, expires_at } = started.data
            return context.json(
                {
                    email: address,
                    with_link,
                    expires_at,
                    // Never in a build, which takes only a secret key, so
                    // Infra sends the email and answers no test
                    development: import.meta.env.DEV ? test : null
                },
                200
            )
        }

        const refused = started.error
        if (refused.reason === "rate-limited") {
            context.header("Retry-After", String(refused.retry_after))
            return failure(
                context,
                429,
                refused.reason,
                "Too many login emails for now",
                { retry_after: refused.retry_after, limit: refused.limit }
            )
        } else if (refused.reason === "not-sent") {
            return failure(
                context,
                502,
                refused.reason,
                "The email didn't go out. Asking again can work at once.",
                forTheTeam(context, email, refused.message)
            )
        } else {
            return failure(
                context,
                503,
                refused.reason,
                UNAVAILABLE,
                forTheTeam(context, email, refused.message)
            )
        }
    })

    // Logs in with the code the visitor typed, or the link's token, which
    // the login page posts from the link's fragment (`/login#<token>`)
    // once the visitor presses to finish, so it stays out of addresses and
    // logs, and a mail scanner that opens the link spends nothing. What's
    // logged of a login that fails is whose it was, never the code or the
    // token (`holds_secret`)
    .post(
        "/auth/verify",
        validated("json", login_verify, { holds_secret: true }),
        async (context) => {
            const proof = context.req.valid("json")
            about(
                context,
                "token" in proof
                    ? { with: "link" }
                    : { with: "code", email: proof.email }
            )
            const verified = await context.var.infra.verifyLogin(
                "token" in proof
                    ? proof
                    : {
                          channel: "email",
                          address: proof.email,
                          code: proof.code
                      }
            )
            if (verified.ok) {
                about(context, { email: verified.data.address })
                const logged_in = await logIn(context.var.database, {
                    email: verified.data.address,
                    link: "token" in proof ? proof.token : null,
                    replacing: sessionToken(context),
                    user_agent: visitorBrowser(context),
                    access: context.var.access,
                    infra: context.var.infra
                })
                if (!logged_in.ok && logged_in.error === "not-listed") {
                    // Not one of the team: whoever else logs in, if anyone
                    // does, or refused (./others.ts)
                    return await OTHERS.logIn(
                        context,
                        verified.data.address,
                        "token" in proof ? "link" : "code"
                    )
                } else if (!logged_in.ok && logged_in.error === "cancelled") {
                    // Claude or an API token made it, and was ended before it
                    // was used (./login-links.ts)
                    return failure(
                        context,
                        400,
                        "link-cancelled",
                        "This link was cancelled: ask for a new one"
                    )
                } else if (!logged_in.ok) {
                    // Their row comes back only once Infra has ended Claude's
                    // connections as it, and Infra didn't
                    return failure(
                        context,
                        503,
                        "unavailable",
                        UNAVAILABLE,
                        forTheTeam(
                            context,
                            verified.data.address,
                            "Infra didn't end Claude's connections as this person's row, which it does before the row takes a new address or comes back to the team"
                        )
                    )
                }
                // The session this browser had, if it was someone else's
                const replaced = sessionToken(context)
                if (replaced !== undefined) {
                    await OTHERS.logOut(context, replaced)
                }
                const { user, token, made_through } = logged_in.data
                setSessionCookie(context, token)
                await markTeamBrowser(context)
                // How, so a login from a link someone made for them
                // (../users/routes.ts) can be told from one they started, and
                // one Claude or an API token made, by which
                console.info("Logged in", {
                    user_id: user.id,
                    user_email: user.email,
                    name: user.name,
                    ip: visitorIp(context),
                    with: "token" in proof ? "link" : "code",
                    ...(made_through === null ? {} : { made_through })
                })
                return context.json(
                    {
                        user,
                        permissions: permissionsOf(
                            context.var.access,
                            user.role
                        )
                    },
                    200
                )
            }

            const refused = verified.error
            if (refused.reason === "wrong-code") {
                return failure(
                    context,
                    400,
                    refused.reason,
                    "That isn't the code",
                    { attempts_left: refused.attempts_left }
                )
            } else if (refused.reason === "no-code") {
                return failure(
                    context,
                    400,
                    refused.reason,
                    "There's no code to try: send a new one"
                )
            } else if (refused.reason === "no-link") {
                return failure(
                    context,
                    400,
                    refused.reason,
                    "The link has expired or was used: send a new one"
                )
            } else {
                // A link's token names no one until Infra says whose it is
                const email = "email" in proof ? proof.email : null
                return failure(
                    context,
                    503,
                    refused.reason,
                    UNAVAILABLE,
                    forTheTeam(context, email, refused.message)
                )
            }
        }
    )

    // Ends this browser's session, whoever's it is
    .post("/auth/logout", async (context) => {
        const token = sessionToken(context)
        if (token !== undefined) {
            await endSession(context.var.database, token)
            await OTHERS.logOut(context, token)
        }
        clearSessionCookie(context)
        return context.json({ logged_out: true as const }, 200)
    })

/**
 * Marks the browser one of the team just logged in on as theirs for good
 * (`visitor_team`), so the site's analytics leave out its visits, logged
 * out as much as in, and marks the team's every visit it made as a visitor
 * before, under the ID in its `visitor` cookie. A browser the site doesn't
 * remember has only the day's hash, which its next batch of events marks
 * (visits/record.ts). Never worth failing a login over: a database that
 * can't mark them is logged, and the next batch marks them anyway.
 */
async function markTeamBrowser(context: Context<ApiEnvironment>) {
    markTeam(context)
    const visitor_id = keptVisitorId(context)
    if (typeof visitor_id === "string") {
        await markTeamVisits(context.var.database, visitor_id).catch(
            (error: unknown) => {
                console.error(
                    "A browser's earlier visits couldn't be marked the team's as they logged in",
                    { visitor_id, error }
                )
            }
        )
    }
}

/**
 * Why login failed, in Infra's words or its package's, as `cause`, for
 * whoever can act on it: one of the business's own people, by the address
 * they typed (`team`, ./app.ts), or anyone on a dev server. A
 * visitor gets the plain message alone, since the cause can name the app's
 * keys and settings, which aren't theirs to read.
 */
function forTheTeam(
    context: Context<ApiEnvironment>,
    email: string | null,
    cause: string
): { cause: string } | Record<never, never> {
    const listed =
        email !== null && listedByEmail(context.var.access, email) !== undefined
    if (import.meta.env.DEV || listed) {
        return { cause }
    } else {
        return {}
    }
}

// How many logins one network may start in an hour: a team's worth of
// people on one office's network, each asking twice, and not a list of
// addresses to try
const LOGIN_STARTS_AN_HOUR = 20
