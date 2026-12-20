import { createHmac, timingSafeEqual } from "node:crypto"
import { z } from "zod"
import { readJson, type WebhookSource } from "../webhooks/sources"

const envelope = z.object({
    id: z.string().min(1).max(180),
    event: z.string().min(1).max(128),
    profiles: z.array(z.object({ id: z.string() })).optional()
})

/** Zernio v1 signs the body, including its stable event ID. Never deduplicate by an unsigned header. */
export function zernioSources(
    environment: Record<string, string | undefined>
): WebhookSource[] {
    const secret = environment.ZERNIO_WEBHOOK_SECRET
    const profile = environment.ZERNIO_PROFILE_ID?.trim()
    if (!secret || !profile) return []
    return [
        {
            name: "zernio",
            verify(delivery) {
                const signature =
                    delivery.headers.get("x-zernio-signature") ??
                    delivery.headers.get("x-late-signature")
                const digest = createHmac("sha256", secret)
                    .update(delivery.bytes)
                    .digest()
                if (
                    !signature ||
                    !/^[a-f0-9]{64}$/.test(signature) ||
                    !timingSafeEqual(digest, Buffer.from(signature, "hex"))
                ) {
                    return {
                        ok: false,
                        error: {
                            reason: "bad-signature",
                            problem: "Invalid Zernio signature"
                        }
                    }
                }
                return { ok: true, data: null }
            },
            deliveryId(delivery) {
                const parsed = readJson(delivery, envelope)
                return parsed.ok ? parsed.data.id : null
            },
            events(delivery) {
                const parsed = readJson(delivery, envelope)
                if (!parsed.ok) return parsed
                const { id, event, profiles } = parsed.data
                if (event === "webhook.test") return { ok: true, data: [] }
                if (profiles?.length !== 1 || profiles[0]?.id !== profile) {
                    return { ok: false, error: "Unexpected Zernio profile" }
                }
                return {
                    ok: true,
                    data: [
                        {
                            name: "zernio-received",
                            id: `zernio-${id}`,
                            data: {
                                event_id: id,
                                kind: event,
                                profile_id: profile
                            }
                        }
                    ]
                }
            }
        }
    ]
}
