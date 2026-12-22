import Zernio, { ZernioV2Error } from "@zernio/node"
import { z } from "zod"

export { ZernioV2Error }

type Environment = Record<string, string | undefined>

// Zernio's API v2 (README.md). The SDK carries v1 beside it, so only its
// `v2` client leaves this file.

/** Nothing this profile can use has the ID it was asked for: gone, off, or another profile's. */
export class ConnectionUnavailable extends Error {}

const connection = z.object({
    id: z.string().min(1),
    platform: z.string(),
    profileId: z.string(),
    // Whose it is on the platform, which whoever asks can check is theirs
    username: z.string().nullish(),
    displayName: z.string().nullish(),
    profileUrl: z.string().nullish(),
    // The permission areas asked for as it was connected, null for them all
    requestedScopeAreas: z.array(z.string()).nullish(),
    // `parked` and `disconnected` accounts refuse calls that need the platform
    status: z.string(),
    isActive: z.boolean(),
    isEnabled: z.boolean(),
    needsReconnection: z.boolean()
})
const page = z.object({
    data: z.array(connection),
    pagination: z
        .object({ nextCursor: z.string().nullable(), hasMore: z.boolean() })
        .refine((value) => !value.hasMore || value.nextCursor, {
            error: "More accounts, with no cursor to read them"
        })
})

/** Follow one provider cursor at a time. Fail closed on a loop or a partial read. */
export async function collectPages<Item>(
    read: (
        cursor: string | undefined
    ) => Promise<{ items: Item[]; next?: string | null }>
) {
    const items: Item[] = []
    const seen = new Set<string>()
    let cursor: string | undefined
    do {
        const result = await read(cursor)
        items.push(...result.items)
        if (!result.next) return items
        if (seen.has(result.next) || seen.size >= 99)
            throw new Error("Incomplete Zernio report")
        cursor = result.next
        seen.add(cursor)
    } while (cursor)
    return items
}

/** Resolve only explicitly selected, enabled connections belonging to this installation. */
export function zernioClient(
    environment: Environment,
    transport: typeof fetch = fetch
) {
    const apiKey = environment.ZERNIO_API_KEY?.trim()
    const profileId = environment.ZERNIO_PROFILE_ID?.trim()
    if (!apiKey || !profileId) return null
    // An attempt has 15 seconds, and a call 30 with the SDK's own retries
    const sdk = new Zernio({
        apiKey,
        fetch: transport,
        v2: { timeout: 15000, deadline: 30000 }
    }).v2
    return {
        /** The v2 client, once `accountId` is a usable connection of this profile. */
        async connect(platform: string, accountId: string) {
            const accounts = await collectPages(async (cursor) => {
                const { data, pagination } = page.parse(
                    await sdk.accounts.listAccounts({
                        query: {
                            profileId,
                            platform,
                            cursor,
                            excludeHidden: true,
                            limit: 100
                        }
                    })
                )
                return {
                    items: data,
                    next: pagination.hasMore ? pagination.nextCursor : null
                }
            })
            const selected = accounts.find(
                (account) =>
                    account.id === accountId &&
                    account.platform === platform &&
                    account.profileId === profileId &&
                    account.status === "connected" &&
                    account.isActive &&
                    account.isEnabled &&
                    !account.needsReconnection
            )
            if (!selected)
                throw new ConnectionUnavailable(
                    "Zernio connection unavailable for this profile"
                )
            return { sdk, accountId, profileId, account: selected }
        },
        /**
         * Whether an account is this profile's, connected or not, for a
         * webhook event that names its account but no profile (webhook.ts).
         */
        async ownsAccount(accountId: string) {
            try {
                const account = connection.parse(
                    await sdk.accounts.getAccount({ path: { accountId } })
                )
                return (
                    account.id === accountId && account.profileId === profileId
                )
            } catch (error) {
                if (error instanceof ZernioV2Error && error.status === 404)
                    return false
                throw error
            }
        }
    }
}

export type ZernioClient = NonNullable<ReturnType<typeof zernioClient>>
