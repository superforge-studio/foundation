import { createHmac } from "node:crypto"
import { expect, test } from "vitest"
import { SECRET, signedHeaders } from "@/backend/webhooks/tests/support/sign"
import { zernioSources } from "../webhook"

const environment = {
    ZERNIO_PROFILE_ID: "shop",
    ZERNIO_WEBHOOK_SECRET: SECRET
}

function sourceWith(changes: Record<string, string> = {}) {
    const [source] = zernioSources({ ...environment, ...changes })
    if (!source) throw new Error("No source")
    return source
}

function delivered(body: string, headers: Record<string, string>) {
    return {
        bytes: Buffer.from(body),
        body,
        headers: new Headers(headers),
        received_at: new Date()
    }
}

// An event as v2 sends one, signed
function event(
    type: string,
    data: Record<string, unknown>,
    rest: Record<string, unknown> = {}
) {
    const body = JSON.stringify({
        id: "evt_1",
        type,
        apiVersion: 2,
        createdAt: "2026-12-12T12:00:00Z",
        data,
        ...rest
    })
    return delivered(body, signedHeaders(body, { id: "evt_1" }))
}

test("there's no source until a profile and a secret are set", () => {
    expect(zernioSources({})).toEqual([])
    expect(zernioSources({ ZERNIO_PROFILE_ID: "shop" })).toEqual([])
    expect(zernioSources({ ZERNIO_WEBHOOK_SECRET: SECRET })).toEqual([])
})

test("a delivery is checked by its v2 signature, over its ID, time and body", () => {
    const source = sourceWith()
    const delivery = event("post.published", {
        object: { id: "p1", profileId: "shop" }
    })
    expect(source.verify(delivery).ok).toBe(true)
    expect(source.deliveryId(delivery)).toBe("evt_1")
    for (const tampered of [
        { bytes: Buffer.from(`${delivery.body} `) },
        {
            headers: new Headers({
                ...signedHeaders(delivery.body, { id: "evt_1" }),
                "webhook-id": "evt_2"
            })
        },
        {
            headers: new Headers(
                signedHeaders(delivery.body, { timestamp: 1700000000 })
            )
        }
    ]) {
        expect(source.verify({ ...delivery, ...tampered })).toMatchObject({
            ok: false,
            error: { reason: "bad-signature" }
        })
    }
})

test("a v1 delivery and a v1 secret are refused", () => {
    const body = JSON.stringify({
        id: "e1",
        event: "analytics.synced",
        profiles: [{ id: "shop" }]
    })
    const old = delivered(body, {
        "x-zernio-signature": createHmac("sha256", SECRET)
            .update(body)
            .digest("hex")
    })
    expect(sourceWith().verify(old)).toMatchObject({
        ok: false,
        error: { reason: "bad-signature" }
    })
    expect(sourceWith().events(old).ok).toBe(false)
    expect(
        sourceWith({
            ZERNIO_WEBHOOK_SECRET: "a-long-secret-someone-chose-for-v1-webhooks"
        }).verify(event("post.published", { object: { id: "p1" } }))
    ).toMatchObject({ ok: false, error: { reason: "unconfigured" } })
})

test("an event says whose it is only when Zernio does, and another profile's is refused", () => {
    const { events } = sourceWith()
    const queued = (type: string, data: Record<string, unknown>) => {
        const read = events(event(type, data))
        return read.ok ? read.data[0] : read
    }
    expect(
        queued("account.connected", {
            reconnected: false,
            object: { id: "a1", profileId: "shop" }
        })
    ).toEqual({
        name: "zernio-received",
        id: "zernio-evt_1",
        data: {
            event_id: "evt_1",
            kind: "account.connected",
            profile_id: "shop",
            account_id: "a1"
        }
    })
    expect(
        queued("account.connected", {
            object: { id: "a1", profileId: "other" }
        })
    ).toMatchObject({ ok: false })
    // Its account on the object, or beside it, and no profile
    expect(
        queued("message.received", { object: { id: "m1", accountId: "a1" } })
    ).toMatchObject({ data: { profile_id: null, account_id: "a1" } })
    expect(
        queued("ad.status_changed", { accountId: "a1", object: { id: "1" } })
    ).toMatchObject({ data: { profile_id: null, account_id: "a1" } })
    // Cut to its IDs
    expect(
        queued("account.disconnected", {
            object: { id: "a1", type: "account" }
        })
    ).toMatchObject({ data: { profile_id: null, account_id: "a1" } })
    expect(queued("balance.low", { object: { id: "b1" } })).toMatchObject({
        data: { profile_id: null, account_id: null }
    })
})

test("a test or a sample starts nothing, and an unknown shape is refused", () => {
    const { events } = sourceWith()
    const nothing = { ok: true, data: [] }
    expect(events(event("webhook.test", { object: { id: "w1" } }))).toEqual(
        nothing
    )
    expect(
        events(
            event(
                "message.received",
                { object: { id: "m1", accountId: "a1" } },
                { test: true }
            )
        )
    ).toEqual(nothing)
    expect(events(delivered("{}", {})).ok).toBe(false)
    expect(
        events(
            event("post.published", { object: { id: "p1" } }, { apiVersion: 3 })
        ).ok
    ).toBe(false)
})
