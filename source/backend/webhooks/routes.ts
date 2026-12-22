import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import type { ApiEnvironment } from "../context"
import { answerFailure, failure, validated } from "../failures"
import { logMiss } from "../misses/log"
import { about, requestFacts } from "../request-facts"
import { takeDelivery } from "./deliveries"

// The largest webhook kept: HighLevel's run to about a megabyte, and most
// are a few kilobytes
const DELIVERY_BODY_LIMIT = 2 * 1024 * 1024

// A source's name in a path: lowercase words and hyphens
const source_path = z.object({
    source: z
        .string()
        .max(60)
        .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
})

/**
 * Webhooks other services post, at /api/webhooks/<source>, from the
 * sources in `context.var.webhook_sources` (sources.ts, README.md). No one
 * logs in for one: its signature says who sent it. It's mounted ahead of
 * the API's check for another site's forms (index.ts), since some senders,
 * like Twilio, post forms, and none sends an Origin.
 *
 * Each delivery is kept as it came, checked, and its events queued for the
 * workflows on them, before it's answered: 200 once it's taken, whether it
 * queued anything or not, 401 `bad-signature` when it isn't its source's,
 * 503 `unconfigured` when the source's secret isn't set, which a sender
 * retries, and 400 `unreadable` for a body that isn't what the source
 * sends. A source that isn't listed is 404 `not-found`, logged as a miss,
 * and keeps nothing. One turned away is logged with what it said, never
 * with its headers, which can hold its signature or a secret.
 */
export const webhookRoutes = new Hono<ApiEnvironment>().post(
    "/webhooks/:source",
    validated("param", source_path),
    bodyLimit({
        maxSize: DELIVERY_BODY_LIMIT,
        onError: (context) =>
            failure(context, 413, "too-large", "A webhook is at most 2 MB")
    }),
    async (context) => {
        const { source: name } = context.req.valid("param")
        const source = context.var.webhook_sources.find(
            (each) => each.name === name
        )
        if (source === undefined) {
            // A sender given an address that isn't one: a miss, logged as
            // the API's own are (misses/log.ts), since a webhook's
            // signature header marks it meant for the app
            logMiss(context.req.raw, 404)
            return answerFailure(
                context,
                404,
                "not-found",
                "No webhook source by that name"
            )
        }

        // The body's bytes as they came, which a signature is over, and
        // the same as text, byte-order mark and all, which is kept
        const bytes = new Uint8Array(await context.req.arrayBuffer())
        const body = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
        if (body.includes("\u0000")) {
            // Postgres can't keep it, so it's refused before it's kept
            return failure(
                context,
                400,
                "unreadable",
                "The body has a NUL character, which can't be kept"
            )
        }
        const delivery = {
            headers: context.req.raw.headers,
            bytes,
            body,
            received_at: new Date()
        }
        // In the log if it's turned away, or its events can't be queued
        about(context, {
            source: name,
            delivery_id: source.deliveryId(delivery),
            payload: body
        })
        const taken = await takeDelivery(context.var.database, source, delivery)
        if (taken.ok) {
            console.info("A webhook was taken", {
                source: name,
                delivery_id: source.deliveryId(delivery),
                ...taken.data
            })
            return context.json({ received: true as const }, 200)
        }

        const { reason, problem } = taken.error
        console.warn("A webhook was turned away", {
            ...requestFacts(context),
            reason,
            problem
        })
        if (reason === "bad-signature") {
            return answerFailure(context, 401, reason, problem)
        } else if (reason === "unconfigured") {
            return answerFailure(context, 503, reason, problem)
        } else {
            return answerFailure(context, 400, reason, problem)
        }
    }
)
