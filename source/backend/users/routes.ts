import { Hono } from "hono"
import { z } from "zod"
import { login_link } from "@/utilities/schemas/auth"
import { user_slug } from "@/utilities/schemas/users"
import { inBrowser, permitted } from "../auth/logged-in"
import { makeLoginLink } from "../auth/login-links"
import { appOrigin, visitorIp } from "../auth/visitor"
import type { ApiEnvironment } from "../context"
import { failure, validated } from "../failures"
import { listUsers } from "./list"

/**
 * The team, under /api/users, for the admin's Settings: whoever
 * may read the team (`permitted("team")`) sees it, and nothing here changes
 * anyone, since the team is listed in code (auth/app.ts) and the database
 * follows it (sync.ts). Whoever may change the team may also make one of
 * them a login link, from a browser only (`inBrowser`).
 */
export const userRoutes = new Hono<ApiEnvironment>()
    .get("/users", permitted("team"), async (context) => {
        const users = await listUsers(context.var.database, context.var.access)
        return context.json({ users }, 200)
    })

    // A login link for someone on the team, by their slug, to text them,
    // which logs them in once, within a day, on the page it says (`to`), or
    // the admin. Only for someone whose role does no more than the asker's,
    // and never through a token: a link is a whole browser's session, with
    // none of a token's limits, so making one is for a person in a browser
    // (auth/README.md, "A login link for someone"). Who made one, and for
    // whom, is logged; the link never is.
    .post(
        "/users/:slug/login-links",
        permitted("team"),
        inBrowser,
        validated("param", z.object({ slug: user_slug })),
        validated("json", login_link),
        async (context) => {
            const { slug } = context.req.valid("param")
            const { to } = context.req.valid("json")
            const made = await makeLoginLink(
                context.var.infra,
                context.var.access,
                {
                    by: context.var.permissions,
                    slug,
                    to,
                    origin: appOrigin(context),
                    ip: visitorIp(context)
                }
            )
            if (made.ok) {
                console.info("Login link made", {
                    user_id: context.var.user.id,
                    for: slug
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
