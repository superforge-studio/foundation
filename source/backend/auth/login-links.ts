import { and, eq, inArray, isNull, lt, type SQL } from "drizzle-orm"
import type { Database } from "@/database"
import { login_links, sessions } from "@/database/schema"
import { now } from "@/database/time"
import { covers, type Permissions } from "@/utilities/permissions"
import { LOGIN_LANDING } from "@/utilities/schemas/auth"
import type { ApiEnvironment } from "../context"
import {
    addressOf,
    listedBySlug,
    nameOf,
    permissionsOf,
    roleOf
} from "./access"
import type { MadeThrough } from "./sessions"
import { sha256 } from "./tokens"

type ApiVariables = ApiEnvironment["Variables"]

/**
 * A login link for someone on the team, which one of them makes for
 * another, or for themselves on another device, and sends them in a text of
 * their own: Infra's `/v1/login/links`, which emails nothing and answers the
 * link. Whoever opens it lands on `/login?to=<to>#<token>`, presses once,
 * and is logged in as `slug`, on `to`: the admin unless it says. It works
 * once, for a day, and a newer login to the same address, a link or an
 * email, replaces it.
 *
 * `by` is whoever's asking, with what their role may do: they may make a
 * link only for someone whose role does no more than theirs, area by area
 * (`covers`), so a link never lets them act as more than they are. `origin`
 * is where the app was reached, which the link goes back to, and `ip`
 * theirs, which Infra's limits count by. The link is a key to the person's
 * account until it's used: it's answered, and never logged or kept.
 *
 * `through` is the API token or Claude's connection asking, and whose it
 * is, or null for a browser: a link one of them makes is kept by its
 * token's hash until it's used (`login_links`), so the session it starts
 * is theirs too (`claimLink`), and ending them ends it
 * (`endWhatWasMadeThrough`). `through_connection` is whether it's a
 * connection, whose token works for up to ten minutes after it's ended:
 * Infra is asked whether it still stands, once its link is kept, and one
 * that's ended gets no link (`stillConnected`).
 */
export async function makeLoginLink(
    {
        infra,
        access,
        database
    }: Pick<ApiVariables, "infra" | "access" | "database">,
    {
        by,
        through,
        through_connection,
        slug,
        to,
        origin,
        ip
    }: {
        by: Permissions
        through: MadeThrough | null
        through_connection: boolean
        slug: string
        to: string | undefined
        origin: string
        ip: string
    }
): AsyncOperationResult<
    { link: string; expires_at: Date; name: string },
    | { reason: "not-listed" }
    | { reason: "above-you"; name: string }
    | { reason: "disconnected" }
    | { reason: "rate-limited"; retry_after: number; limit: string }
    | { reason: "unavailable"; message: string }
> {
    const listed = listedBySlug(access, slug)
    if (listed === undefined) {
        return { ok: false, error: { reason: "not-listed" } }
    }
    const name = nameOf(listed)
    if (!covers(by, permissionsOf(access, roleOf(listed)))) {
        return { ok: false, error: { reason: "above-you", name } }
    }
    const query = new URLSearchParams({ to: to ?? LOGIN_LANDING })
    const made = await infra.makeLoginLink({
        channel: "email",
        address: addressOf(listed),
        ip,
        link_to: `${origin}/login?${query}`
    })
    if (made.ok) {
        const { link, expires_at } = made.data
        if (through !== null) {
            await keepLink(database, link, expires_at, through)
        }
        if (through !== null && through_connection) {
            const connected = await stillConnected(infra, database, through)
            if (!connected.ok) {
                return connected
            }
        }
        return { ok: true, data: { link, expires_at, name } }
    } else if (made.error.reason === "rate-limited") {
        const { retry_after, limit } = made.error
        return {
            ok: false,
            error: { reason: "rate-limited", retry_after, limit }
        }
    } else {
        return {
            ok: false,
            error: { reason: "unavailable", message: made.error.message }
        }
    }
}

// Whether the connection that just made a link still stands. Asked after
// the link is kept, so a connection ended meanwhile is either seen here or
// cancels the link itself, as ending it does. When it doesn't stand, or
// Infra can't say, whatever it made is ended here
async function stillConnected(
    infra: ApiVariables["infra"],
    database: Database,
    { made_through, made_by }: MadeThrough
): AsyncOperationResult<
    null,
    { reason: "disconnected" } | { reason: "unavailable"; message: string }
> {
    const listed = await infra.agentConnections(made_by)
    if (!listed.ok) {
        // Only the links: the connection may stand, and so may its sessions
        await cancelLinks(database, eq(login_links.made_through, made_through))
        return {
            ok: false,
            error: { reason: "unavailable", message: listed.error.message }
        }
    } else if (listed.data.some(({ id }) => id === made_through)) {
        return { ok: true, data: null }
    } else {
        await endWhatWasMadeThrough(database, made_through)
        return { ok: false, error: { reason: "disconnected" } }
    }
}

// Cancels these links not used yet, which log no one in from then on
async function cancelLinks(database: Pick<Database, "update">, which: SQL) {
    await database
        .update(login_links)
        .set({ cancelled_at: now })
        .where(and(which, isNull(login_links.cancelled_at)))
}

// Keeps a link Claude or an API token made, by its token's hash, until it's
// used or runs out, clearing away those that have run out. The token is the
// link's fragment (`/login?to=<to>#<token>`).
async function keepLink(
    database: Database,
    link: string,
    expires_at: Date,
    { made_through, made_by }: MadeThrough
) {
    const token = new URL(link).hash.slice(1)
    await database.delete(login_links).where(lt(login_links.expires_at, now))
    await database.insert(login_links).values({
        token_hash: await sha256(token),
        made_through,
        made_by,
        expires_at
    })
}

/**
 * As the link with this token is used: what made it, if Claude or an API
 * token did, so the session it starts is theirs too (`startSession`);
 * `"cancelled"` when what made it was ended first, so it logs no one in;
 * or null for any other link, one someone made in a browser or a login
 * email's, whose session is its person's alone. Its row goes, since the
 * link works once.
 */
export async function claimLink(
    database: Database,
    token: string
): Promise<MadeThrough | "cancelled" | null> {
    const [claimed] = await database
        .delete(login_links)
        .where(eq(login_links.token_hash, await sha256(token)))
        .returning({
            made_through: login_links.made_through,
            made_by: login_links.made_by,
            cancelled_at: login_links.cancelled_at
        })
    if (claimed === undefined) {
        return null
    } else if (claimed.cancelled_at !== null) {
        return "cancelled"
    } else {
        const { made_through, made_by } = claimed
        return { made_through, made_by }
    }
}

/**
 * Ends what the links an API token or Claude's connection made started,
 * as revoking the token, or ending the connection, does: the sessions,
 * whoever's they are, and the links not used yet, which log no one in
 * from then on. Answers how many sessions it ended.
 */
export async function endWhatWasMadeThrough(database: Database, id: string) {
    return await endWhatWasMade(database, {
        links: eq(login_links.made_through, id),
        sessions: eq(sessions.made_through, id)
    })
}

/**
 * `endWhatWasMadeThrough` for every token and connection of these people,
 * as taking them off the team does: Infra ends their connections without
 * naming them, so the sessions are found by whose they were.
 */
export async function endWhatWasMadeBy(
    database: Database,
    user_ids: readonly string[]
) {
    if (user_ids.length === 0) {
        return 0
    } else {
        return await endWhatWasMade(database, {
            links: inArray(login_links.made_by, user_ids),
            sessions: inArray(sessions.made_by, user_ids)
        })
    }
}

// Cancels the links not used yet before ending the sessions, so a link
// used meanwhile is either refused or its session ended (`claimLink`
// deletes its row as the session starts, in one transaction)
async function endWhatWasMade(
    database: Database,
    which: { links: SQL; sessions: SQL }
) {
    return await database.transaction(async (transaction) => {
        await cancelLinks(transaction, which.links)
        const ended = await transaction
            .delete(sessions)
            .where(which.sessions)
            .returning({ token_hash: sessions.token_hash })
        return ended.length
    })
}
