import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { EVENTS_BODY_LIMIT } from "@/utilities/schemas/events"
import { consent_answer, page_batch } from "@/utilities/schemas/visits"
import { maybeLoggedIn } from "../auth/logged-in"
import { visitorIp, visitorUserAgent } from "../auth/visitor"
import type { ApiEnvironment } from "../context"
import { failure, validated } from "../failures"
import { isBot } from "./browsers"
import {
    followAnswer,
    forgetVisitor,
    keepConsent,
    keptConsent,
    keptVisitorId
} from "./cookies"
import { countPageEvents } from "./limit"
import { recordVisit } from "./record"
import { decideVisitor } from "./visitors"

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
    // A batch of the page's events, `{ sent_at, events }`. Answers whether
    // the page asks the visitor, and sets, renews or clears their
    // `visitor` cookie by whether the site remembers them. A database
    // that's down fails the batch (500), which the page sends again: it's
    // kept whole or not at all. A network past what a day allows is
    // refused (429 `too-many`, limit.ts), which the page drops.
    .post(
        "/visits",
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
                    return failure(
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
            const { remembered, ask } = await recordVisit(context.var, {
                mode,
                visitor: {
                    id,
                    consent: keptConsent(context),
                    user_id: context.var.user?.id ?? null,
                    ip,
                    user_agent
                },
                sent_at,
                events
            })

            followAnswer(context, { id, kept_id, remembered })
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

    // Whether the site remembers this browser, as the next batch would
    // decide it (`decideVisitor`, visitors.ts), keeping nothing and setting
    // no cookie: what a third party's script that may only run for a
    // remembered visitor, like Meta's pixel, waits for, since a batch's
    // answer comes seconds after the page loads (frontend/visitors/
    // README.md, "Meta's pixel"). `{ remembered }`, never cached.
    .get("/visits/remembered", (context) => {
        const mode = context.var.visitor_mode
        const { remembered_id } = decideVisitor(context.var.locate, {
            mode,
            visitor: {
                // As a batch would have it: the cookie's ID, or the new one
                // it would hold, and none in `never`
                id:
                    mode === "never"
                        ? null
                        : (keptVisitorId(context) ?? crypto.randomUUID()),
                consent: keptConsent(context),
                ip: visitorIp(context),
                user_agent: visitorUserAgent(context)
            }
        })
        return context.json({ remembered: remembered_id !== null }, 200)
    })
