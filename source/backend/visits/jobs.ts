import { and, asc, eq, gt, inArray, not, type SQL, sql } from "drizzle-orm"
import type { PgColumn } from "drizzle-orm/pg-core"
import { z } from "zod"
import { defineJob, NOTHING_OUTSIDE } from "@/backend/jobs/define"
import type { Database } from "@/database"
import { analytics_events, analytics_visits } from "@/database/schema"
import { APP_VISIT_REFERENCES } from "./app"
import { CLOSING_NAMES, visitThatOpened } from "./late"
import { lockVisitor, VISIT_GAP } from "./record"
import { markRobots, summarizeVisits, wrongMarks } from "./summarize"

// How many visits each step works out again
const BATCH = 500

// What a step answered, as DBOS keeps it and hands it back to a run that
// starts again: checked as it's read (workbench/writing-code.md, "Zod
// where data comes in")
const step_answer = z.object({
    checked: z.number().int(),
    marked: z.number().int(),
    unmarked: z.number().int(),
    last_id: z.string().nullable()
})

// The next batch of visits after `after`, by ID, and how many of their marks
// `judge` finds wrong, or puts right
async function judgeBatch(
    database: Database,
    after: string | null,
    judge: typeof wrongMarks | typeof markRobots
) {
    const batch = await database
        .select({ id: analytics_visits.id })
        .from(analytics_visits)
        .where(after === null ? undefined : gt(analytics_visits.id, after))
        .orderBy(asc(analytics_visits.id))
        .limit(BATCH)
    const wrong = await judge(
        database,
        batch.map(({ id }) => id)
    )
    const marked = wrong.filter(({ robot }) => robot).length
    return {
        checked: batch.length,
        marked,
        unmarked: wrong.length - marked,
        last_id: batch.at(-1)?.id ?? null
    }
}

// The next batch of visits after `after`, by ID, each wrong mark among them
// put right (summarize.ts)
export async function markRobotVisits(
    database: Database,
    after: string | null
) {
    return await database.transaction((transaction) =>
        judgeBatch(transaction, after, markRobots)
    )
}

/** What `find-robot-visits` would do, counted and changing nothing. */
export async function planRobotVisits(database: Database) {
    let marked = 0
    let unmarked = 0
    let after: string | null = null
    let last = BATCH
    while (last === BATCH) {
        const batch = await judgeBatch(database, after, wrongMarks)
        marked += batch.marked
        unmarked += batch.unmarked
        last = batch.checked
        after = batch.last_id
    }
    return { marked, unmarked }
}

/**
 * Marks the robots' visits kept before the rule was what it is now
 * (robots.ts), and unmarks those it no longer calls one, 500 at a time: a
 * visit kept since is marked as it's kept. Only a visit whose mark changes
 * is written, only its mark, and none is deleted. One with any of its
 * events gone (prune.ts) can't be told, so stays as it is. Safe to run again, since a visit only
 * ever says what the rule does.
 */
export const findRobotVisits = defineJob({
    name: "find-robot-visits",
    description:
        "Checks every visit whose events are all kept against the rule for robots, 500 at a time: marks a robot's (robot = true), so reports leave it out, and unmarks one the rule no longer calls a robot's. Changes only visits whose mark would change, and deletes nothing. For visits kept before the rule was what it is now. Look at the dry run first. Takes nothing: {}.",
    input: z.object({}),
    plan: async (database) => {
        const { marked, unmarked } = await planRobotVisits(database)
        return {
            summary: `Visits that would be newly marked a robot's, and left out of reports: ${marked}. Visits marked now that would be unmarked, and counted again: ${unmarked}. None would be deleted.`,
            changes: marked + unmarked
        }
    },
    outside: () => NOTHING_OUTSIDE,
    title: () => "Find the robots' visits",
    run: async (_input, context) => {
        let marked = 0
        let unmarked = 0
        let after: string | null = null
        let batch = 0
        let last = BATCH
        while (last === BATCH) {
            const answer = step_answer.parse(
                await context.step(`mark-robots-batch-${batch}`, () =>
                    markRobotVisits(context.database, after)
                )
            )
            last = answer.checked
            after = answer.last_id
            marked += answer.marked
            unmarked += answer.unmarked
            batch += 1
        }
        console.info("Robots' visits found", { marked, unmarked })
        return { marked, unmarked }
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
    outside: () => NOTHING_OUTSIDE,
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

// How far apart two of the same closing event can be and still be one sent
// twice
const REPEATED_WITHIN_SECONDS = 2

// A visit whose every event only closes a page, with none that viewed one:
// a tab closed late, from before that joined the visit it belongs to
// (late.ts). One with no events left (prune.ts) can't be told, so isn't.
const ONLY_CLOSING = sql<boolean>`(
    ${analytics_visits.views} = 0
    and exists (select 1 from ${analytics_events} as closing where closing.visit_id = ${analytics_visits.id})
    and not exists (select 1 from ${analytics_events} as other where other.visit_id = ${analytics_visits.id} and other.name not in (${CLOSING_NAMES}))
)`

// Whether a row of the app's own names the visit (./app.ts), which is then
// left as it is. Both as text, since the app's column may be either
function namedBy(references: PgColumn[]): SQL<boolean> {
    const named = references.map(
        (column) =>
            sql`exists (select 1 from ${column.table} where ${column}::text = ${analytics_visits.id}::text)`
    )
    return named.length === 0
        ? sql<boolean>`false`
        : sql<boolean>`(${sql.join(named, sql` or `)})`
}

// The visits to repair after `after`, by ID, at most a batch of them
async function lateVisits(
    database: Database,
    after: string | null,
    references: PgColumn[]
) {
    return await database
        .select({
            id: analytics_visits.id,
            visitor_id: analytics_visits.visitor_id
        })
        .from(analytics_visits)
        .where(
            and(
                ONLY_CLOSING,
                not(namedBy(references)),
                after === null ? undefined : gt(analytics_visits.id, after)
            )
        )
        .orderBy(asc(analytics_visits.id))
        .limit(BATCH)
}

// Where each event of a late visit belongs, by the rule a new one is kept
// by (record.ts): the visit that opened its page, and whether that had
// ended by then, or no visit
async function whereEventsBelong(
    database: Database,
    visit: { id: string; visitor_id: string }
) {
    const events = await database
        .select({
            id: analytics_events.id,
            path: analytics_events.path,
            occurred_at: analytics_events.occurred_at
        })
        .from(analytics_events)
        .where(eq(analytics_events.visit_id, visit.id))
        .orderBy(asc(analytics_events.occurred_at), asc(analytics_events.id))
    const placed = []
    for (const event of events) {
        const opened =
            event.path === null
                ? null
                : await visitThatOpened(database, {
                      visitor_id: visit.visitor_id,
                      path: event.path,
                      at: event.occurred_at
                  })
        placed.push({
            id: event.id,
            visit_id: opened?.id ?? null,
            late:
                opened !== null &&
                event.occurred_at.getTime() - opened.ended_at.getTime() >
                    VISIT_GAP
        })
    }
    return placed
}

const joined_answer = z.object({
    found: z.number().int(),
    joined: z.number().int(),
    deleted: z.number().int(),
    last_id: z.string().nullable()
})

// The next batch of late visits after `after`, each ended: its events moved
// to the visits that opened their pages, those worked out again, and the
// visit deleted, with whatever event had none. Each in a transaction of its
// own that holds the visitor, so a batch of theirs that arrives meanwhile
// waits, and reads it as it's left.
export async function joinLateVisits(
    database: Database,
    after: string | null,
    references: PgColumn[] = APP_VISIT_REFERENCES
) {
    const batch = await lateVisits(database, after, references)
    let joined = 0
    let deleted = 0
    for (const visit of batch) {
        const moved = await database.transaction(async (transaction) => {
            await lockVisitor(transaction, visit.visitor_id)
            // Still what it was, now nothing else can change it
            const [still] = await transaction
                .select({ id: analytics_visits.id })
                .from(analytics_visits)
                .where(
                    and(
                        eq(analytics_visits.id, visit.id),
                        ONLY_CLOSING,
                        not(namedBy(references))
                    )
                )
            if (still === undefined) {
                return null
            }
            const changed = new Set<string>()
            for (const event of await whereEventsBelong(transaction, visit)) {
                if (event.visit_id !== null) {
                    changed.add(event.visit_id)
                    await transaction
                        .update(analytics_events)
                        .set({
                            visit_id: event.visit_id,
                            ...(event.late
                                ? {
                                      properties: sql`${analytics_events.properties} || '{"late": true}'::jsonb`
                                  }
                                : {})
                        })
                        .where(eq(analytics_events.id, event.id))
                }
            }
            await summarizeVisits(transaction, [...changed])
            await transaction
                .delete(analytics_visits)
                .where(eq(analytics_visits.id, visit.id))
            return changed.size > 0
        })
        if (moved === true) {
            joined += 1
        } else if (moved === false) {
            deleted += 1
        }
    }
    return {
        found: batch.length,
        joined,
        deleted,
        last_id: batch.at(-1)?.id ?? null
    }
}

// Each closing event with the same one, in every way but its time, just
// before it in its visit: the same batch kept twice
const REPEATS = sql`(
    select id, visit_id, visitor_id from (
        select ${analytics_events.id} as id, ${analytics_events.visit_id} as visit_id, ${analytics_events.visitor_id} as visitor_id,
            ${analytics_events.occurred_at} - lag(${analytics_events.occurred_at}) over (
                partition by ${analytics_events.visitor_id}, ${analytics_events.visit_id}, ${analytics_events.name}, ${analytics_events.path}, ${analytics_events.properties}
                order by ${analytics_events.occurred_at}, ${analytics_events.id}
            ) as since
        from ${analytics_events}
        where ${analytics_events.name} in (${CLOSING_NAMES}) and ${analytics_events.visit_id} is not null
    ) as closing
    where since <= make_interval(secs => ${REPEATED_WITHIN_SECONDS})
)`

const removed_answer = z.object({ removed: z.number().int() })

// The next batch of repeated closing events, deleted, and their visits
// worked out again: each is gone once it is, so the next batch is the next
// 500
export async function removeRepeats(database: Database) {
    const found = z
        .array(
            z.object({
                id: z.string(),
                visit_id: z.string(),
                visitor_id: z.string()
            })
        )
        .parse(
            (
                await database.execute(
                    sql`select id, visit_id, visitor_id from ${REPEATS} as repeats order by id limit ${BATCH}`
                )
            ).rows
        )
    for (const visitor_id of new Set(found.map((each) => each.visitor_id))) {
        const theirs = found.filter((each) => each.visitor_id === visitor_id)
        await database.transaction(async (transaction) => {
            await lockVisitor(transaction, visitor_id)
            await transaction.delete(analytics_events).where(
                inArray(
                    analytics_events.id,
                    theirs.map((each) => each.id)
                )
            )
            await summarizeVisits(transaction, [
                ...new Set(theirs.map((each) => each.visit_id))
            ])
        })
    }
    return { removed: found.length }
}

/** What `repair-late-visits` would do, counted and changing nothing. */
export async function planLateVisits(
    database: Database,
    references: PgColumn[] = APP_VISIT_REFERENCES
) {
    let joined = 0
    let deleted = 0
    let after: string | null = null
    let last = BATCH
    while (last === BATCH) {
        const batch = await lateVisits(database, after, references)
        for (const visit of batch) {
            const placed = await whereEventsBelong(database, visit)
            if (placed.some((event) => event.visit_id !== null)) {
                joined += 1
            } else {
                deleted += 1
            }
        }
        last = batch.length
        after = batch.at(-1)?.id ?? null
    }
    const [named] = await database
        .select({ count: sql<number>`count(*)::integer` })
        .from(analytics_visits)
        .where(and(ONLY_CLOSING, namedBy(references)))
    const repeats = z
        .array(z.object({ count: z.number().int() }))
        .parse(
            (
                await database.execute(
                    sql`select count(*)::integer as count from ${REPEATS} as repeats`
                )
            ).rows
        )
    return {
        joined,
        deleted,
        left_alone: named?.count ?? 0,
        repeats: repeats[0]?.count ?? 0
    }
}

/**
 * Repairs what was kept before a tab closed late joined its own visit
 * (late.ts): removes each closing event kept twice, then ends each visit
 * made of nothing but closing events, its events joined to the visits that
 * opened their pages, or deleted with it when none did. A visit with
 * anything a person did stays, and so does one a row of the app's own names
 * (`APP_VISIT_REFERENCES`). Safe to run again: what it repaired is no
 * longer found.
 */
export const repairLateVisits = defineJob({
    name: "repair-late-visits",
    description:
        "Repairs visits kept before a tab closed late joined its own visit. Removes each leave (or other event that only closes a page) kept twice within 2 seconds, then joins each visit with no page viewed and nothing done to the visit that opened its page, deleting the empty one, or deletes it with its events when no visit in the week before did. Leaves alone any visit with something a person did, or that another record names. Look at the dry run first. Takes nothing: {}.",
    input: z.object({}),
    plan: async (database) => {
        const { joined, deleted, left_alone, repeats } =
            await planLateVisits(database)
        return {
            summary: `Visits that were only a tab closed late: ${joined} would be joined to the visit that opened the page, and ${deleted} deleted with their events, since no visit did. ${left_alone} more would be left alone, since another record names them. Repeated events that would be removed: ${repeats}.`,
            changes: joined + deleted + repeats
        }
    },
    outside: () => NOTHING_OUTSIDE,
    title: () => "Repair the visits a tab closed late made",
    run: async (_input, context) => {
        // The repeats first, so what's moved is moved once
        let repeats = 0
        let batch = 0
        let last = BATCH
        while (last === BATCH) {
            const answer = removed_answer.parse(
                await context.step(`remove-repeats-${batch}`, () =>
                    removeRepeats(context.database)
                )
            )
            last = answer.removed
            repeats += last
            batch += 1
        }

        let joined = 0
        let deleted = 0
        let after: string | null = null
        batch = 0
        last = BATCH
        while (last === BATCH) {
            const answer = joined_answer.parse(
                await context.step(`join-batch-${batch}`, () =>
                    joinLateVisits(context.database, after)
                )
            )
            last = answer.found
            after = answer.last_id
            joined += answer.joined
            deleted += answer.deleted
            batch += 1
        }
        const repaired = { joined, deleted, repeats }
        console.info("Late visits repaired", repaired)
        return repaired
    }
})
