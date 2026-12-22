import { Hono } from "hono"
import { z } from "zod"
import { login_link } from "@/utilities/schemas/auth"
import { user_slug } from "@/utilities/schemas/users"
import { loggedInThemselves, permitted } from "../auth/logged-in"
import { makeLoginLink } from "../auth/login-links"
import { appOrigin, visitorIp } from "../auth/visitor"
import type { ApiEnvironment } from "../context"
import { described } from "../described"
import { failure, validated } from "../failures"
import { listUsers } from "./list"

/**
 * The team, under /api/users, for the admin's Settings: whoever
 * may read the team (`permitted("team")`) sees it, and nothing here changes
 * anyone, since the team is listed in code (auth/app.ts) and the database
 * follows it (sync.ts). Whoever may change the team may also make one of
 * them a login link: in a browser they logged in to themselves, or through
 * Claude or an API token that may change it (`loggedInThemselves`).
 */
export const userRoutes = new Hono<ApiEnvironment>()
    .get(
        "/users",
        described(
            "The team, as backend/auth/app.ts lists them, active and deactivated, each with their role and what it lets them do."
        ),
        permitted("team"),
        async (context) => {
            const users = await listUsers(
                context.var.database,
                context.var.access
            )
            return context.json({ users }, 200)
        }
    )

    // A login link for someone on the team, by their slug, to text them,
    // which logs them in once, within a day, on the page it says (`to`), or
    // the admin. Only for someone whose role does no more than the asker's.
    // One Claude or an API token makes starts a session that's theirs too:
    // ending them ends it, and it can't make a link, a token or let Claude
    // in (auth/README.md, "A login link for someone"). So a session one of
    // them started can't make one either (`loggedInThemselves`). Who made
    // one, for whom and through what is logged; the link never is.
    .post(
        "/users/:slug/login-links",
        described(
            "A login link for someone on the team, by their slug, to text them: it logs them in once, within a day, on the page `to` names, or the admin. Only for someone whose role does no more than yours. For testing, add tracking_exclude=1 before the fragment. Never use the testing parameter for prospects, ads or customer mail."
        ),
        permitted("team"),
        loggedInThemselves,
        validated("param", z.object({ slug: user_slug })),
        validated("json", login_link),
        async (context) => {
            const { slug } = context.req.valid("param")
            const { to } = context.req.valid("json")
            const { user, credential_id } = context.var
            const made = await makeLoginLink(context.var, {
                by: context.var.permissions,
                through:
                    credential_id === null
                        ? null
                        : { made_through: credential_id, made_by: user.id },
                through_connection: context.var.logged_in_with === "agent",
                slug,
                to,
                origin: appOrigin(context),
                ip: visitorIp(context)
            })
            if (made.ok) {
                // Through what, a browser, Claude or an API token, and which
                console.info("Login link made", {
                    user_id: user.id,
                    user_email: user.email,
                    for: slug,
                    with: context.var.logged_in_with,
                    ...(credential_id === null
                        ? {}
                        : { made_through: credential_id })
                })
                const { link, expires_at } = made.data
                return context.json({ link, expires_at }, 200)
            }

            const refused = made.error
            if (refused.reason === "not-listed") {
                return failure(
                    context,
                    404,
                    refused.reason,
                    "No one on the team has that slug"
                )
            } else if (refused.reason === "above-you") {
                return failure(
                    context,
                    403,
                    refused.reason,
                    `${refused.name}'s role can do more than yours, so you can't make a link that logs in as them`
                )
            } else if (refused.reason === "disconnected") {
                return failure(
                    context,
                    401,
                    refused.reason,
                    "This connection was ended, so it can't make a login link"
                )
            } else if (refused.reason === "rate-limited") {
                context.header("Retry-After", String(refused.retry_after))
                return failure(
                    context,
                    429,
                    refused.reason,
                    "Too many logins for them for now",
                    { retry_after: refused.retry_after, limit: refused.limit }
                )
            } else {
                // Whoever asks is on the team, so they're told why, in
                // Infra's words or its package's, as login tells them
                return failure(
                    context,
                    503,
                    refused.reason,
                    "Login links aren't working right now. Try again soon.",
                    { cause: refused.message }
                )
            }
        }
    )
