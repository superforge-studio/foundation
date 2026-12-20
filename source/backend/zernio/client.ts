import Zernio from "@zernio/node"
import { z } from "zod"

type Environment = Record<string, string | undefined>

const connection = z.object({
    _id: z.string().min(1),
    platform: z.string(),
    profileId: z.union([
        z.string(),
        z.object({ _id: z.string() }).transform((value) => value._id)
    ]),
    isActive: z.boolean(),
    enabled: z.boolean(),
    needsReconnection: z.boolean().optional()
})
const page = z.object({
    accounts: z.array(connection),
    pagination: z.object({ nextCursor: z.string().nullish() }).optional()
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
    const sdk = new Zernio({ apiKey, timeout: 15000, fetch: transport })
    return {
        async connect(platform: string, accountId: string) {
            const accounts = await collectPages(async (cursor) => {
                const response = await sdk.accounts.listAccounts({
                    query: { profileId, platform, cursor, excludeHidden: true }
                })
                const parsed = page.parse(response.data)
                return {
                    items: parsed.accounts,
                    next: parsed.pagination?.nextCursor
                }
            })
            const selected = accounts.find(
                (account) =>
                    account._id === accountId &&
                    account.platform === platform &&
                    account.profileId === profileId &&
                    account.isActive &&
                    account.enabled &&
                    !account.needsReconnection
            )
            if (!selected)
                throw new Error(
                    "Zernio connection unavailable for this profile"
                )
            return { sdk, accountId, profileId }
        }
    }
}

export type ZernioClient = NonNullable<ReturnType<typeof zernioClient>>
