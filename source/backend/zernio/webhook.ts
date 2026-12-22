import { z } from "zod"
import { readJson, type WebhookSource } from "../webhooks/sources"
import { verifyStandardWebhook } from "../webhooks/standard"

// Only what says whose an event is. `data.object` is the resource it's
// about, cut to its IDs when it's large (`dataTruncated`).
const envelope = z.object({
    id: z.string().min(1).max(180),
    type: z.string().min(1).max(128),
    apiVersion: z.literal(2),
    test: z.boolean().optional(),
    data: z.object({
        accountId: z.string().nullish(),
        object: z.object({
            id: z.string().nullish(),
            accountId: z.string().nullish(),
            profileId: z.string().nullish()
        })
    })
})

// The events whose object is the account itself
const ABOUT_AN_ACCOUNT = /^(whatsapp\.)?account\./

/**
 * Zernio's v2 webhooks, signed as Standard Webhooks says. Unlike v1's, an
 * event has no list of its profiles: one whose object names another
 * profile is refused, and one that names none is queued with a null
 * `profile_id`, for its workflow to check (README.md, "Whose event it is").
 */
export function zernioSources(
    environment: Record<string, string | undefined>
): WebhookSource[] {
    const secret = environment.ZERNIO_WEBHOOK_SECRET?.trim()
    const profile = environment.ZERNIO_PROFILE_ID?.trim()
    if (!secret || !profile) return []
    return [
        {
            name: "zernio",
            verify(delivery) {
                // Zernio signs with any other text as it's written, like a
                // v1 webhook's secret, which this check would misread
                if (!secret.startsWith("whsec_")) {
                    return {
                        ok: false,
                        error: {
                            reason: "unconfigured",
                            problem:
                                "ZERNIO_WEBHOOK_SECRET isn't a v2 webhook's secret, which starts whsec_ (backend/zernio/README.md)"
                        }
                    }
                }
                return verifyStandardWebhook(delivery, secret)
            },
            deliveryId: (delivery) => delivery.headers.get("webhook-id"),
            events(delivery) {
                const parsed = readJson(
                    delivery,
                    z.union([
                        z.object({ type: z.literal("webhook.test") }),
                        envelope
                    ])
                )
                if (!parsed.ok) return parsed
                const event = parsed.data
                // A sample's data is made up
                if (!("data" in event) || event.test) {
                    return { ok: true, data: [] }
                }
                const { object, accountId } = event.data
                if (object.profileId && object.profileId !== profile) {
                    return { ok: false, error: "Unexpected Zernio profile" }
                }
                return {
                    ok: true,
                    data: [
                        {
                            name: "zernio-received",
                            id: `zernio-${event.id}`,
                            data: {
                                event_id: event.id,
                                kind: event.type,
                                profile_id: object.profileId ?? null,
                                account_id:
                                    (ABOUT_AN_ACCOUNT.test(event.type)
                                        ? object.id
                                        : (object.accountId ?? accountId)) ??
                                    null
                            }
                        }
                    ]
                }
            }
        }
    ]
}
