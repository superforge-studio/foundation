import { expect, test, vi } from "vitest"
import {
    ConnectionUnavailable,
    collectPages,
    ZernioV2Error,
    zernioClient
} from "../client"

const environment = { ZERNIO_PROFILE_ID: "shop", ZERNIO_API_KEY: "test-key" }

function account(id: string, changes: Record<string, unknown> = {}) {
    return {
        id,
        platform: "facebook",
        profileId: "shop",
        status: "connected",
        isActive: true,
        isEnabled: true,
        needsReconnection: false,
        ...changes
    }
}

// Zernio's answers, from the API v2 only
function answering(answer: (url: URL) => Response) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init)
        const url = new URL(request.url)
        expect(url.origin).toBe("https://api.zernio.com")
        expect(url.pathname).toMatch(/^\/v2\/accounts/)
        expect(request.headers.get("authorization")).toBe("Bearer test-key")
        return answer(url)
    })
}

function listing(...data: unknown[]) {
    return Response.json({
        data,
        pagination: { nextCursor: null, hasMore: false }
    })
}

test("it's off until a key and a profile are set", () => {
    expect(zernioClient({})).toBeNull()
    expect(zernioClient({ ZERNIO_API_KEY: "test-key" })).toBeNull()
    expect(zernioClient({ ZERNIO_PROFILE_ID: "shop" })).toBeNull()
})

test("only a usable connection in the configured profile can be used", async () => {
    const transport = answering((url) => {
        expect(url.searchParams.get("profileId")).toBe("shop")
        return listing(
            account("page"),
            account("foreign", { profileId: "other" }),
            account("inactive", { isActive: false }),
            account("disabled", { isEnabled: false }),
            account("parked", { status: "parked" }),
            account("expired", { status: "disconnected" }),
            account("broken", { needsReconnection: true })
        )
    })
    const client = zernioClient(environment, transport)
    const connected = await client?.connect("facebook", "page")
    expect(connected).toMatchObject({ accountId: "page", profileId: "shop" })
    // The v2 client itself, not the one that has v1 beside it
    expect(connected?.sdk).toHaveProperty("metrics.queryMetaAds")
    expect(connected?.sdk).not.toHaveProperty("v2")
    for (const id of [
        "foreign",
        "inactive",
        "disabled",
        "parked",
        "expired",
        "broken",
        "missing"
    ]) {
        await expect(client?.connect("facebook", id)).rejects.toThrow(
            ConnectionUnavailable
        )
    }
    await expect(client?.connect("instagram", "page")).rejects.toThrow(
        ConnectionUnavailable
    )
})

test("a connection says whose it is, and what it may not say is missing", async () => {
    const transport = answering(() =>
        listing(
            account("page", {
                username: "exampleshop",
                displayName: "Example Shop",
                profileUrl: "https://www.facebook.com/exampleshop",
                requestedScopeAreas: ["analytics"],
                platformUserId: "123"
            }),
            account("unnamed", {
                username: null,
                displayName: null,
                profileUrl: null,
                requestedScopeAreas: null
            }),
            account("bare")
        )
    )
    const client = zernioClient(environment, transport)
    const connected = await client?.connect("facebook", "page")
    expect(connected?.account).toMatchObject({
        username: "exampleshop",
        displayName: "Example Shop",
        profileUrl: "https://www.facebook.com/exampleshop",
        requestedScopeAreas: ["analytics"]
    })
    const unnamed = await client?.connect("facebook", "unnamed")
    expect(unnamed?.account).toMatchObject({
        username: null,
        requestedScopeAreas: null
    })
    const bare = await client?.connect("facebook", "bare")
    expect(bare?.account.profileUrl).toBeUndefined()
})

test("Zernio refusing the list isn't an unavailable connection", async () => {
    const transport = answering(() =>
        Response.json(
            {
                error: {
                    code: "insufficient_permissions",
                    message: "No",
                    retryable: false
                }
            },
            { status: 403 }
        )
    )
    const refused = zernioClient(environment, transport)?.connect(
        "facebook",
        "page"
    )
    await expect(refused).rejects.toThrow(ZernioV2Error)
    await expect(refused).rejects.toMatchObject({ status: 403 })
})

test("a connection on a later page is found, and a partial list is refused", async () => {
    const transport = answering((url) =>
        url.searchParams.get("cursor") === "more"
            ? listing(account("page"))
            : Response.json({
                  data: [account("first")],
                  pagination: { nextCursor: "more", hasMore: true }
              })
    )
    await expect(
        zernioClient(environment, transport)?.connect("facebook", "page")
    ).resolves.toMatchObject({ accountId: "page" })
    expect(transport).toHaveBeenCalledTimes(2)

    const partial = answering(() =>
        Response.json({
            data: [account("page")],
            pagination: { nextCursor: null, hasMore: true }
        })
    )
    await expect(
        zernioClient(environment, partial)?.connect("facebook", "page")
    ).rejects.toThrow()
})

test("an account is this profile's, someone else's or unknown, and a failure is none of those", async () => {
    const failure = (status: number, code: string) =>
        Response.json(
            { error: { code, message: code, retryable: false } },
            { status }
        )
    const transport = answering((url) => {
        switch (url.pathname) {
            case "/v2/accounts/page":
                return Response.json(
                    account("page", { status: "disconnected" })
                )
            case "/v2/accounts/foreign":
                return Response.json(account("foreign", { profileId: "other" }))
            case "/v2/accounts/missing":
                return failure(404, "account_not_found")
            default:
                return failure(403, "insufficient_permissions")
        }
    })
    const client = zernioClient(environment, transport)
    expect(await client?.ownsAccount("page")).toBe(true)
    expect(await client?.ownsAccount("foreign")).toBe(false)
    expect(await client?.ownsAccount("missing")).toBe(false)
    await expect(client?.ownsAccount("refused")).rejects.toMatchObject({
        code: "insufficient_permissions"
    })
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
