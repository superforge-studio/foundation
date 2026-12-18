import { and, asc, gt, sql } from "drizzle-orm"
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
