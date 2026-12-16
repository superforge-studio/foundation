import { inArray } from "drizzle-orm"
import { users } from "@/database/schema"
import { FOUNDATION_SEARCH_VECTORS } from "@/database/search"
import { defineSearchKind } from "../search/define"

/**
 * Someone on the team, found by their name or their email address, or a
 * piece of it, for a role that may read the team, and opening Settings,
 * where the team is. Someone taken off the list is found too, and says so.
 */
export const teamMemberSearch = defineSearchKind({
    kind: "team_member",
    area: "team",
    from: users,
    id: users.id,
    vector: FOUNDATION_SEARCH_VECTORS.team_member(users),
    at: null,
    about: null,
    show: async (database, ids) => {
        const found = await database
            .select({
                id: users.id,
                name: users.name,
                email: users.email,
                deactivated_at: users.deactivated_at
            })
            .from(users)
            .where(inArray(users.id, ids))
        return found.map((user) => ({
            id: user.id,
            label:
                user.deactivated_at === null
                    ? "Team member"
                    : "Team member, taken off the list",
            title: user.name ?? user.email,
            snippet: user.email,
            path: "/admin/settings",
            about: null
        }))
    }
})
