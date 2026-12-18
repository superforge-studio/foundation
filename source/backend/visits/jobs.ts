import { and, asc, eq, gt, inArray, sql } from "drizzle-orm"
import { z } from "zod"
import { defineJob } from "@/backend/jobs/define"
import type { Database } from "@/database"
import { analytics_visits } from "@/database/schema"
import { ROBOT_VISIT_UNDER_MS } from "./robots"
import { summarizeVisits } from "./summarize"

// How many visits each step works out again
const BATCH = 500

// A visit short enough to be a robot's: the only ones the rule can mark
const SHORT = sql`${analytics_visits.ended_at} - ${analytics_visits.started_at} < make_interval(secs => ${ROBOT_VISIT_UNDER_MS / 1000})`

// What a step answered, as DBOS keeps it and hands it back to a run that
// starts again: checked as it's read (workbench/writing-code.md, "Zod
// where data comes in")
const step_answer = z.object({
    worked_out: z.number().int(),
    last_id: z.string().nullable()
})

// The next batch of short visits after `after`, by ID, worked out again
// from their events, which marks a robot's (summarize.ts)
export async function workOutShortVisits(
    database: Database,
    after: string | null
) {
    const batch = await database
        .select({ id: analytics_visits.id })
        .from(analytics_visits)
        .where(
            after === null ? SHORT : and(SHORT, gt(analytics_visits.id, after))
        )
        .orderBy(asc(analytics_visits.id))
        .limit(BATCH)
    const ids = batch.map(({ id }) => id)
    await summarizeVisits(database, ids)
    return { worked_out: ids.length, last_id: ids.at(-1) ?? null }
}

/**
 * Works out again every visit that lasted under a second, 500 at a time,
 * which marks a robot's (robots.ts): for the visits kept before the rule
 * was, which a visit kept since is marked by as it's kept. Safe to run
 * again, since a visit only ever says what its events do.
 */
export const findRobotVisits = defineJob({
    name: "find-robot-visits",
    description:
        "Works out again every visit that lasted under a second, 500 at a time, marking a robot's (robot = true) so reports leave it out. For visits kept before robots were told apart. Takes nothing: {}.",
    input: z.object({}),
    plan: async (database) => {
        const [counted] = await database
            .select({
                short: sql<number>`count(*)::integer`,
                robots: sql<number>`(count(*) filter (where ${analytics_visits.robot}))::integer`
            })
            .from(analytics_visits)
            .where(SHORT)
        const short = counted?.short ?? 0
        const robots = counted?.robots ?? 0
        return {
            summary: `${short} visits lasted under a second and would be worked out again, ${robots} of them marked a robot's already.`,
            changes: short
        }
    },
    title: () => "Find the robots' visits",
    run: async (_input, context) => {
        let worked_out = 0
        let after: string | null = null
        let batch = 0
        let last = BATCH
        while (last === BATCH) {
            const answer = step_answer.parse(
                await context.step(`work-out-batch-${batch}`, () =>
                    workOutShortVisits(context.database, after)
                )
            )
            last = answer.worked_out
            after = answer.last_id
            worked_out += last
            batch += 1
        }
        console.info("Short visits worked out again", { worked_out })
        return { worked_out }
    }
})

// A visit not yet the team's, of a browser one of the team was on for
// another of its visits, by the visitor's index: the ones to mark
const UNMARKED = and(
    eq(analytics_visits.team, false),
    sql`exists (select 1 from ${analytics_visits} as team_visit where team_visit.visitor_id = ${analytics_visits.visitor_id} and team_visit.team)`
)

// What a step of `find-team-visits` answered, checked as it's read
const marked_answer = z.object({ marked: z.number().int() })

// The next batch of the team's browsers' visits that aren't marked theirs,
// marked: each drops out of `UNMARKED` as it is, so the next batch is the
// next 500
export async function markTeamBrowsersVisits(database: Database) {
    const batch = database
        .select({ id: analytics_visits.id })
        .from(analytics_visits)
        .where(UNMARKED)
        .orderBy(asc(analytics_visits.id))
        .limit(BATCH)
    const marked = await database
        .update(analytics_visits)
        .set({ team: true })
        .where(inArray(analytics_visits.id, batch))
        .returning({ id: analytics_visits.id })
    return { marked: marked.length }
}

/**
 * Marks the team's every visit of a browser one of them was logged in on
 * for another, 500 at a time: for the visits kept before a browser that
 * logged in stayed the team's (team.ts), which one kept since is marked by
 * as it's kept, and as they log in. A remembered browser joins its visits
 * by its `visitor` cookie's ID across days; one the site doesn't remember,
 * by the day's hash, within the day. Safe to run again, since it only
 * marks.
 */
export const findTeamVisits = defineJob({
    name: "find-team-visits",
    description:
        "Marks the team's (team = true) every visit of a browser one of the team was logged in on for another, 500 at a time, so reports leave out what they did on the site logged out, before and after. For visits kept before a browser that logged in stayed the team's. Takes nothing: {}.",
    input: z.object({}),
    plan: async (database) => {
        const [counted] = await database
            .select({
                visits: sql<number>`count(*)::integer`,
                browsers: sql<number>`count(distinct ${analytics_visits.visitor_id})::integer`
            })
            .from(analytics_visits)
            .where(UNMARKED)
        const visits = counted?.visits ?? 0
        const browsers = counted?.browsers ?? 0
        return {
            summary: `${visits} visits of ${browsers} ${browsers === 1 ? "browser" : "browsers"} the team was logged in on would be marked the team's.`,
            changes: visits
        }
    },
    title: () => "Find the team's visits",
    run: async (_input, context) => {
        let marked = 0
        let batch = 0
        let last = BATCH
        while (last === BATCH) {
            const answer = marked_answer.parse(
                await context.step(`mark-batch-${batch}`, () =>
                    markTeamBrowsersVisits(context.database)
                )
            )
            last = answer.marked
            marked += last
            batch += 1
        }
        console.info("The team's browsers' visits marked", { marked })
        return { marked }
    }
})
