import { Hono } from "hono"
import { search_query } from "@/utilities/schemas/search"
import { loggedIn } from "../auth/logged-in"
import type { ApiEnvironment } from "../context"
import { described } from "../described"
import { failure, validated } from "../failures"
import { searchFor } from "./find"

/**
 * The search, `GET /api/search`, for anyone on the team: what they typed,
 * found in every kind of record their role may read (./kinds.ts), each
 * kind by its own area, so it takes `loggedIn` rather than one area's
 * `permitted`, and a kind they ask for by name that they may not read is
 * refused as `permitted` would. The admin's palette asks it as someone
 * types, Claude through the app's MCP, and a script with a token.
 * README.md, beside this file, has what it takes and answers.
 */
export const searchRoutes = new Hono<ApiEnvironment>().get(
    "/search",
    described(
        "Everything you may read found by its words: each kind's matches, ranked, with a snippet and where it opens."
    ),
    loggedIn,
    validated("query", search_query),
    async (context) => {
        const asked = context.req.valid("query")
        const found = await searchFor(
            context.var.database,
            context.var.permissions,
            {
                words: asked.q,
                kinds: asked.kinds,
                about: asked.about,
                after: asked.after,
                before: asked.before,
                order: asked.order,
                limit: asked.limit,
                cursor: asked.cursor
            }
        )
        if (found.ok) {
            return context.json(found.data, 200)
        } else if (found.error.reason === "unknown-kind") {
            return failure(
                context,
                400,
                "unknown-kind",
                `There's no kind of record called ${found.error.kind} to search`,
                { kind: found.error.kind }
            )
        } else if (found.error.reason === "not-permitted") {
            return failure(
                context,
                403,
                "not-permitted",
                `You can't see ${found.error.area} here, so you can't search ${found.error.kind}`,
                { area: found.error.area, level: "read" }
            )
        } else {
            return failure(
                context,
                400,
                "nothing-to-find",
                "A search needs a word to find, not only words to leave out"
            )
        }
    }
)
