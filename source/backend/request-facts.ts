import type { Context } from "hono"
import { z } from "zod"
import { describeSpan } from "@/utilities/tracing"

// What a request's log lines say of it beside what went wrong: which
// request it was, who sent it, what they sent, and who it was about, under
// the names every line uses (workbench/writing-code.md, "Logging and
// tracing"). A refusal (failures.ts) and a route that threw log it all, so
// a route says who its request is about once, and logs nothing itself.
// Secrets are taken out as the line is written (utilities/logs/).

type Facts = Record<string, unknown>

// What a request's routes said of it, for as long as it's answered
const said = new WeakMap<Context, Facts>()

/**
 * Says who or what this request is about, for its trace, and for the log if
 * it's refused or fails: `about(context, { contact_id, email })`, as soon as
 * the route knows.
 * Never a secret, like a login's code or token: hiding one is the logs' last
 * resort, not a place to send one.
 */
export function about(context: Context, facts: Facts) {
    said.set(context, { ...said.get(context), ...facts })
    describeSpan(facts)
}

// Whoever the login middleware found (auth/logged-in.ts), if anyone
const logged_in = z.object({ id: z.string(), email: z.string() })

/**
 * The request as its log lines say it: the call, the visitor's network and
 * browser, whoever's logged in, and whatever the route said it was about.
 */
export function requestFacts(context: Context): Facts {
    const { search } = new URL(context.req.url)
    const user = logged_in.safeParse(context.get("user"))
    return {
        method: context.req.method,
        path: context.req.path,
        query: search === "" ? undefined : search,
        ip: context.req.header("X-Real-IP"),
        user_agent: context.req.header("User-Agent"),
        user_id: user.data?.id,
        user_email: user.data?.email,
        ...said.get(context)
    }
}
