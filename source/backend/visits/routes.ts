import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { EVENTS_BODY_LIMIT } from "@/utilities/schemas/events"
import { consent_answer, page_batch } from "@/utilities/schemas/visits"
import { maybeLoggedIn } from "../auth/logged-in"
import { visitorIp, visitorUserAgent } from "../auth/visitor"
import type { ApiEnvironment } from "../context"
import { described } from "../described"
import { answerFailure, failure, validated } from "../failures"
import { isBot } from "./browsers"
import {
    followAnswer,
    forgetVisitor,
    keepConsent,
    keptConsent,
    keptTeam,
    keptVisitorId,
    markTeam
} from "./cookies"
import { countPageEvents } from "./limit"
import { recordVisit } from "./record"
import { markTeamVisits } from "./team"

/**
 * What visitors do on the site's pages, under /api/visits: the pages'
 * script (frontend/visitors/) posts its events here, to the site's own
 * address, so an ad blocker sees nothing to block. The server adds who the
 * visitor is, what they answered and where they are, keeps the events in
 * its own database (record.ts), and decides by `context.var.visitor_mode`
 * (utilities/visitors.ts) whether the site remembers them, with the
 * `visitor` cookie (cookies.ts), and whether their page asks them first
 * (README.md).
 */
export const visitRoutes = new Hono<ApiEnvironment>()
    .post(
        "/visits/exclude",
        described(
            "For the test browser itself. Give testers a site page with tracking_exclude=1. Never use it for ads, customer emails or prospects."
        ),
        async (context) => {
            const established = keptTeam(context)
            const id = keptVisitorId(context)
            if (typeof id === "string")
                await markTeamVisits(context.var.database, id)
            markTeam(context)
            context.header("Cache-Control", "no-store")
            return context.json({ established }, 200)
        }
    )
    // A batch of the page's events, `{ sent_at, events }`. Answers whether
    // the page asks the visitor, and sets, renews or clears their
    // `visitor` cookie by whether the site remembers them, and marks one
    // of the team's browsers as theirs (`visitor_team`). A database
    // that's down fails the batch (500), which the page sends again: it's
    // kept whole or not at all. A network past what a day allows is
    // refused (429 `too-many`, limit.ts), which the page drops.
    .post(
        "/visits",
        described(
            "A batch of a page's events, which the site's own pages send: not for calling yourself."
        ),
        bodyLimit({
            maxSize: EVENTS_BODY_LIMIT,
            onError: (context) =>
                failure(
                    context,
                    413,
                    "too-large",
                    "A batch of a page's events is at most 64 KB"
                )
        }),
        validated("json", page_batch),
        maybeLoggedIn,
        async (context) => {
            const { sent_at, events } = context.req.valid("json")
            const ip = visitorIp(context)
            const user_agent = visitorUserAgent(context)

            // Counted against the network's day, before anything is kept,
            // unless one of the team sent it, or a bot, whose events are
            // dropped
            if (context.var.user === null && !isBot(user_agent)) {
                const counted = await countPageEvents(context.var.database, {
                    ip,
                    events
                })
                if (!counted.ok) {
                    const { retry_after } = counted.error
                    context.header("Retry-After", String(retry_after))
                    // Logged once for the network's day (limit.ts)
                    return answerFailure(
                        context,
                        429,
                        "too-many",
                        "This network has sent all the page events a day allows",
                        { retry_after }
                    )
                }
            }

            const mode = context.var.visitor_mode
            const kept_id = keptVisitorId(context)
            // The ID the cookie holds, or a new one, which the cookie holds
            // once the site remembers them; none at all in `never`
            const id =
                mode === "never" ? null : (kept_id ?? crypto.randomUUID())
            const { remembered, visitor_id, ask, team } = await recordVisit(
                context.var,
                {
                    mode,
                    visitor: {
                        id,
                        id_is_new: typeof kept_id !== "string",
                        consent: keptConsent(context),
                        user_id: context.var.user?.id ?? null,
                        team_browser: keptTeam(context),
                        ip,
                        user_agent
                    },
                    sent_at,
                    events
                }
            )

            followAnswer(context, { id: visitor_id, kept_id, remembered })
            // One of the team's browsers stays theirs, though they log out
            if (team) {
                markTeam(context)
            }
            return context.json({ ask }, 200)
        }
    )

    // What the visitor answered the banner, kept in `visitor_consent`, which
    // every batch after it is decided by. Declining forgets their `visitor`
    // cookie at once; accepting lets the next batch's answer set it.
    .post(
        "/visits/consent",
        validated("json", consent_answer),
        async (context) => {
            const { consent } = context.req.valid("json")
            keepConsent(context, consent)
            if (consent === "declined") {
                forgetVisitor(context)
            }
            return context.body(null, 204)
        }
    )
