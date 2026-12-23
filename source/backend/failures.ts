import { zValidator } from "@hono/zod-validator"
import type { Context, ErrorHandler, NotFoundHandler } from "hono"
import { HTTPException } from "hono/http-exception"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import type { z } from "zod"
import { recordError } from "@/utilities/tracing"
import { recordInput } from "./described"
import type { HeldJob } from "./jobs/ask"
import { logMiss } from "./misses/log"
import { about, requestFacts } from "./request-facts"

// How every route fails, in the one shape the site, scripts and agents all
// read (utilities/schemas/failures.ts): `{ error: { reason, message } }`,
// with the status that says what kind of failure it is. Each is logged,
// with who sent the request, who it was about and what they sent
// (request-facts.ts), so what someone ran into can be found by their email
// or their contact's ID.

type Details = Record<string, string | number | boolean>

// Every reason but `needs-approval`, which only `needsApproval` answers: it
// always has the link to the page that approves what was asked, so a route
// that wrote one by hand, and could leave the link out, doesn't typecheck
type Answerable<Reason extends string> = Reason extends "needs-approval"
    ? never
    : Reason

/**
 * Answers `status` with a failure: `reason` for a program to branch on,
 * `message` for a person, and any `details` a caller can act on, like a
 * 429's `retry_after` (utilities/schemas/failures.ts has the ones a page
 * reads). The typed client knows the reason and the details, so a page can
 * tell one failure from another. It's logged (`logRefusal`).
 */
export function failure<
    Reason extends string,
    Status extends ContentfulStatusCode,
    Given extends Details = Record<never, never>
>(
    context: Context,
    status: Status,
    reason: Reason & Answerable<Reason>,
    message: string,
    details?: Given
) {
    logRefusal(context, { status, reason, problem: message, ...details })
    return context.json({ error: { ...details, reason, message } }, status)
}

/**
 * `failure` for one whoever calls it has logged, with more than this could
 * say, or that happens too often to log each time, like a network's page
 * events past its day's (visits/).
 */
export function answerFailure<
    Reason extends string,
    Status extends ContentfulStatusCode,
    Given extends Details = Record<never, never>
>(
    context: Context,
    status: Status,
    reason: Reason & Answerable<Reason>,
    message: string,
    details?: Given
) {
    return context.json({ error: { ...details, reason, message } }, status)
}

/**
 * Refuses what only starts once a person approves it: 403 `needs-approval`,
 * with the link to the page that approves exactly this, in its own field
 * and in words whoever asked can pass straight on. It takes a request
 * that's been saved (jobs/ask.ts), the only thing that has such a link, so
 * nobody is ever refused without one.
 */
export function needsApproval(context: Context, held: HeldJob) {
    const { request_id, link, why } = held
    logRefusal(context, {
        status: 403,
        reason: "needs-approval",
        problem: why,
        request_id
    })
    const because = why === null ? "" : `, because ${why}`
    return context.json(
        {
            error: {
                reason: "needs-approval" as const,
                message: `This needs your approval${because}. Open this link and click Approve: ${link}`,
                link,
                request_id
            }
        },
        403
    )
}

// A request that was refused, on one line: which, whose, about whom, and
// why. Someone who isn't logged in and brought no token isn't worth one:
// it's a page finding out. `cause` never is, whoever is answered it: it's
// Infra's own words, which could hold a login link
function logRefusal(
    context: Context,
    {
        cause: _cause,
        ...why
    }: { status: number; reason: string; [detail: string]: unknown }
) {
    if (
        why.status === 401 &&
        context.req.header("Authorization") === undefined
    ) {
        return
    }
    const facts = { ...requestFacts(context), ...why }
    if (why.status >= 500) {
        console.warn("A request was refused", facts)
    } else {
        console.info("A request was refused", facts)
    }
}

/**
 * A route's input checked with zod, `target` being what's checked: the
 * `json` body, the `param`s in its path, the `query`. The handler reads it
 * with `context.req.valid(target)`, and the typed client knows its shape.
 * Input that doesn't fit is answered 400 with `invalid`, and what didn't
 * fit, field by field, so a form can say which. Every route checks its
 * input this way, with a schema from utilities/schemas/ when a form checks
 * the same. What it checks is recorded for list_routes, which shows the
 * schema to an agent (./described.ts).
 *
 * A body is logged with the request if it's refused, here or later, or if
 * its route throws. One that carries a secret, like a login's code, says
 * so (`holds_secret`), and never is.
 */
export function validated<
    Target extends "json" | "param" | "query" | "form" | "header" | "cookie",
    Schema extends z.ZodType
>(target: Target, schema: Schema, { holds_secret = false } = {}) {
    const middleware = zValidator(target, schema, (result, context) => {
        // The path and the query are in every line about the request
        if ((target === "json" || target === "form") && !holds_secret) {
            about(context, { submitted: result.data })
        }
        if (!result.success) {
            logRefusal(context, {
                status: 400,
                reason: "invalid",
                issues: result.error.issues
            })
            return context.json(
                {
                    error: {
                        reason: "invalid" as const,
                        message:
                            "The request doesn't fit what this route takes",
                        issues: result.error.issues.map((issue) => ({
                            path: issue.path.join("."),
                            message: issue.message
                        }))
                    }
                },
                400
            )
        }
    })
    // So list_routes shows what the route takes (./described.ts)
    recordInput(middleware, { target, schema })
    return middleware
}

/**
 * A path under /api that no route answers, logged (misses/log.ts): the API
 * says so itself, since its routes answer 404 too, for what isn't there,
 * which isn't a miss.
 */
export const answerNotFound: NotFoundHandler = (context) => {
    logMiss(context.req.raw, 404)
    return answerFailure(
        context,
        404,
        "not-found",
        "No route answers this path"
    )
}

/**
 * A body larger than its route takes, for `bodyLimit`'s `onError`: 413
 * `too-large`.
 */
export function tooLarge(context: Context) {
    return failure(
        context,
        413,
        "too-large",
        "The request's body is larger than this route takes"
    )
}

/**
 * A route that threw: a bug, or something it was never meant to handle,
 * since an expected failure is answered, not thrown. It's logged with its
 * request and what was sent, a failed query by its statement, its values
 * and Postgres's own words (utilities/logs/), its request's span is marked
 * failed with the error (utilities/tracing.ts), and the caller learns only
 * that it failed. Hono's own refusals throw too, before the route runs,
 * and are answered as what they are: a body that isn't JSON is 400
 * `invalid`, and any other its own status, as `refused`.
 */
export const answerUnexpected: ErrorHandler = (error, context) => {
    const request = requestFacts(context)
    if (error instanceof HTTPException && error.status === 400) {
        console.warn("A request's body couldn't be read", {
            ...request,
            content_type: context.req.header("Content-Type"),
            problem: error.message
        })
        return answerFailure(
            context,
            400,
            "invalid",
            "The request doesn't fit what this route takes"
        )
    } else if (error instanceof HTTPException) {
        console.warn("A request was refused", {
            ...request,
            status: error.status,
            reason: "refused",
            problem: error.message
        })
        return answerFailure(
            context,
            error.status,
            "refused",
            "This request can't be answered"
        )
    } else {
        console.error("A route threw", { ...request, error })
        recordError(error)
        return answerFailure(context, 500, "unexpected", "Something went wrong")
    }
}
