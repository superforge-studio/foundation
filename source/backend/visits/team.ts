import { and, eq, sql } from "drizzle-orm"
import type { Database } from "@/database"
import { analytics_visits } from "@/database/schema"
import { judgeVisitsAgain } from "./summarize"

// The team's own visits, which every report leaves out (`where not team`):
// a browser that has logged in is the team's for good, before and after,
// logged in or not. README.md, "The team's own", has the rules.

/**
 * Whether `visitor_id` has a visit of the team's: a browser one of them
 * logged in on, whose visits all are, by the visitor's index.
 */
export async function wasTeams(database: Database, visitor_id: string) {
    const [found] = await database
        .select({ one: sql`1` })
        .from(analytics_visits)
        .where(
            and(
                eq(analytics_visits.visitor_id, visitor_id),
                eq(analytics_visits.team, true)
            )
        )
        .limit(1)
    return found !== undefined
}

/**
 * Marks every visit of `visitor_id`'s the team's, those before it was known
 * to be one of theirs among them, so what the browser did as a visitor
 * before someone logged in on it stops counting too. Kept, never deleted,
 * as a robot's are. One marked a robot's for its screen, or as one nobody
 * saw, is no longer: a person logs in (robots.ts). Answers how many it
 * marked.
 */
export async function markTeamVisits(database: Database, visitor_id: string) {
    const marked = await database
        .update(analytics_visits)
        .set({ team: true })
        .where(
            and(
                eq(analytics_visits.visitor_id, visitor_id),
                eq(analytics_visits.team, false)
            )
        )
        .returning({ id: analytics_visits.id })
    if (marked.length > 0) {
        await judgeVisitsAgain(database, visitor_id)
    }
    return marked.length
}
