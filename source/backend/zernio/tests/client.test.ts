import { createHmac } from "node:crypto"
import { expect, test, vi } from "vitest"
import { collectPages, zernioClient } from "../client"
import { zernioSources } from "../webhook"

const environment = {
    ZERNIO_PROFILE_ID: "shop",
    ZERNIO_API_KEY: "test-key",
    ZERNIO_WEBHOOK_SECRET: "test-secret"
}
test("only an active connection in the configured profile can be used", async () => {
    const transport = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const request = new Request(input, init)
            expect(request.headers.get("authorization")).toBe("Bearer test-key")
            expect(new URL(request.url).searchParams.get("profileId")).toBe(
                "shop"
            )
            return Response.json({
                accounts: ["shop", "other"].map((id) => ({
                    _id: id,
                    platform: "facebook",
                    profileId: { _id: id },
                    enabled: true,
                    isActive: true
                }))
            })
        }
    )
    expect(zernioClient({})).toBeNull()
    const client = zernioClient(environment, transport)
    expect(await client?.connect("facebook", "shop")).toMatchObject({
        accountId: "shop"
    })
    await expect(client?.connect("facebook", "other")).rejects.toThrow()
    await expect(client?.connect("instagram", "shop")).rejects.toThrow()
})
test("pagination follows cursors and refuses a loop", async () => {
    expect(
        await collectPages(async (cursor) =>
            cursor ? { items: [2] } : { items: [1], next: "more" }
        )
    ).toEqual([1, 2])
    await expect(
        collectPages(async () => ({ items: [], next: "again" }))
    ).rejects.toThrow()
})
test("signed deliveries only route a single profile and use the signed id", () => {
    expect(zernioSources({})).toEqual([])
    const [source] = zernioSources(environment)
    if (!source) throw new Error("No source")
    const body = JSON.stringify({
        event: "analytics.synced",
        id: "e1",
        profiles: [{ id: "shop" }]
    })
    const bytes = Buffer.from(body)
    const signature = createHmac("sha256", environment.ZERNIO_WEBHOOK_SECRET)
        .update(bytes)
        .digest("hex")
    const d = {
        bytes,
        body,
        headers: new Headers({
            "x-zernio-signature": signature,
            "x-zernio-event-id": "untrusted"
        }),
        received_at: new Date()
    }
    expect(source.verify(d).ok).toBe(true)
    expect(source.verify({ ...d, bytes: Buffer.from(`${body} `) }).ok).toBe(
        false
    )
    expect(source.deliveryId(d)).toBe("e1")
    expect(source.events(d)).toMatchObject({
        ok: true,
        data: [{ id: "zernio-e1" }]
    })
    expect(
        source.events({ ...d, body: body.replace("shop", "other") }).ok
    ).toBe(false)
    expect(source.events({ ...d, body: "{}" }).ok).toBe(false)
})
