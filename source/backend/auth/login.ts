import { eq } from "drizzle-orm"
import type { Database } from "@/database"
import { users } from "@/database/schema"
import { now } from "@/database/time"
import type { Infra } from "../infra"
import { announce } from "../live/announce"
import { clearConnections, comingBack, keepListed } from "../users/sync"
import { type Access, listedByEmail, listing } from "./access"
import { claimLink } from "./login-links"
import { startSession, TEAM_ROW_COLUMNS, type TeamMember } from "./sessions"

/**
 * Whether `email` may start logging in, before Infra is asked to email it:
 * only someone on the team, as ./app.ts lists them.
 */
export function mayLogIn(access: Access, email: string) {
    return listedByEmail(access, email) !== undefined
}

/**
 * Logs in the team member with this email, once Infra has said it's
 * theirs: makes their row follow the list (users/sync.ts), making it if the
 * server hasn't since they were listed, marks them logged in now, and
 * starts a session in place of this browser's (`replacing`), all together.
 * A row that has to come back first, deactivated or with another address,
 * has Infra end Claude's connections as it, and `unavailable` is the answer
 * when Infra doesn't. Answers them, with the names and role the list gives
 * them, the new session's token, for its cookie, and what made the link
 * it started from, if Claude or an API token did. Refuses anyone the list
 * doesn't have.
 *
 * `link` is the link's token, when it's a link they logged in with: one
 * Claude or an API token made starts a session that's theirs too
 * (login-links.ts's `claimLink`), and one whose token or connection was
 * ended since is refused, `cancelled`.
 */
export async function logIn(
    database: Database,
    {
        email,
        link,
        replacing,
        user_agent,
        access,
        infra
    }: {
        email: string
        link: string | null
        replacing: string | undefined
        user_agent: string | null
        access: Access
        infra: Infra
    }
): AsyncOperationResult<
    { user: TeamMember; token: string; made_through: string | null },
    "not-listed" | "unavailable" | "cancelled"
> {
    const listed = listedByEmail(access, email)
    if (listed === undefined) {
        return { ok: false, error: "not-listed" }
    } else {
        const cleared = await clearConnections(
            infra,
            await comingBack(database, [listed])
        )
        return await database.transaction(async (transaction) => {
            const kept = await keepListed(transaction, listed, cleared)
            if (!kept.ok) {
                return { ok: false, error: "unavailable" }
            }
            const { id } = kept.data
            const made =
                link === null ? null : await claimLink(transaction, link)
            if (made === "cancelled") {
                return { ok: false, error: "cancelled" }
            }
            const [row] = await transaction
                .update(users)
                .set({ logged_in_at: now })
                .where(eq(users.id, id))
                .returning(TEAM_ROW_COLUMNS)
            if (row === undefined) {
                throw new Error("A team member's row went missing")
            }
            const token = await startSession(
                transaction,
                id,
                replacing,
                user_agent,
                made
            )
            // Settings' Team shows when each person last logged in: every
            // open admin reads it again once this commits (live/)
            await announce(transaction, { kind: "team", id })
            const user: TeamMember = { ...row, ...listing(listed) }
            const made_through = made?.made_through ?? null
            return { ok: true, data: { user, token, made_through } }
        })
    }
}
