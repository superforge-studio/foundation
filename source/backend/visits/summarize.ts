import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm"
import type { Database } from "@/database"
import { analytics_events, analytics_visits } from "@/database/schema"
import { LAST_EVENT_AT } from "./late"
import {
    didAppsOwn,
    goneAtOnce,
    isRobot,
    neverSeen,
    onNoIphonesScreen,
    onRobotScreen
} from "./robots"

const events = analytics_events

// The click IDs each ad network puts in a landing's address, which the
// pages' script keeps as properties of the first `view`
// (frontend/visitors/describe.ts)
const AD_CLICK_IDS = {
    google: ["gclid", "gbraid", "wbraid"],
    meta: ["fbclid"],
    microsoft: ["msclkid"],
    tiktok: ["ttclid"],
    linkedin: ["li_fat_id"]
}

// One of an event's properties, as text
function property(name: string) {
    return sql`(${events.properties} ->> ${name})`
}

// What the visit's first `view`, its landing, says: null when it doesn't,
// whatever a later page does
function ofLanding(value: SQL) {
    return sql`(array_agg(${value} order by ${events.occurred_at}, ${events.id}) filter (where ${events.name} = 'view'))[1]`
}

// How many of the visit's events are named `name`
function countOf(name: string) {
    return sql`(count(*) filter (where ${events.name} = ${name}))::integer`
}

// The network whose click ID the event's address carries: whose ad was
// clicked, for all but Meta, whose ID rides on every tap out of Facebook
// and Instagram, an ad's or not (README.md, "A visit")
const ad_network = sql`case ${sql.join(
    Object.entries(AD_CLICK_IDS).map(
        ([network, ids]) =>
            sql`when coalesce(${sql.join(
                ids.map((id) => property(id)),
                sql`, `
            )}) is not null then ${network}`
    ),
    sql` `
)} end`

/**
 * Works each of `visit_ids` out again from the events it has: when it
 * started and ended (a tab closed late left out, late.ts), how many pages it viewed and links and buttons it
 * clicked, whether it bounced (one page viewed at most, and nothing
 * clicked), whether it's a robot's (robots.ts, which reads what else is known
 * of it too), where it landed and left, and where it came from, as its
 * landing said (the referrer, the campaign and the click ID). Called in the
 * transaction that added the events, so a visit always says what its
 * events do, whatever order they arrived in. A visit whose events are gone
 * (prune.ts) is left as it was.
 *
 * The visits are locked first, and worked out in a statement of its own
 * after, so two that work out one visit at once, like a page's batch and
 * something the server says happened (`judgeVisitsAgain`), take turns and
 * the second sees what the first did.
 */
export async function summarizeVisits(database: Database, visit_ids: string[]) {
    if (visit_ids.length === 0) {
        return
    }
    await lockVisits(database, visit_ids)
    const summed = summedOf(database, visit_ids)
    await database
        .with(summed)
        .update(analytics_visits)
        .set({
            started_at: summedColumn("started_at"),
            ended_at: summedColumn("ended_at"),
            views: summedColumn("views"),
            clicks: summedColumn("clicks"),
            bounced: sql`${summedColumn("views")} <= 1 and ${summedColumn("clicks")} = 0`,
            robot: ROBOT,
            landing_path: summedColumn("landing_path"),
            exit_path: summedColumn("exit_path"),
            referrer: summedColumn("referrer"),
            utm_source: summedColumn("utm_source"),
            utm_medium: summedColumn("utm_medium"),
            utm_campaign: summedColumn("utm_campaign"),
            utm_term: summedColumn("utm_term"),
            utm_content: summedColumn("utm_content"),
            ad_network: summedColumn("ad_network")
        })
        .from(summed)
        .where(eq(analytics_visits.id, summed.visit_id))
}

/**
 * Works out again whether each visit of `visitor_id`'s marked a robot's
 * still is, as something says a person is there that isn't one of the
 * visit's own events: what the server says happened (record.ts), or what
 * the app knows (`APP_KNOWN_VISITS`, app.ts). A visit marked before that,
 * for its screen or as one nobody saw, is unmarked. In a transaction of its own, and a failure is
 * logged and never thrown, since a mark is never worth failing a login or
 * a form over: `find-robot-visits` (jobs.ts) puts it right.
 */
export async function judgeVisitsAgain(database: Database, visitor_id: string) {
    try {
        await database.transaction(async (transaction) => {
            const marked = await transaction
                .select({ id: analytics_visits.id })
                .from(analytics_visits)
                .where(
                    and(
                        eq(analytics_visits.visitor_id, visitor_id),
                        eq(analytics_visits.robot, true)
                    )
                )
            await markRobots(
                transaction,
                marked.map(({ id }) => id)
            )
        })
    } catch (error) {
        console.error("A visitor's visits weren't judged again", {
            visitor_id,
            error
        })
    }
}

/**
 * The visits among `visit_ids` whose `robot` is wrong by the rule as it is
 * now, and what it would be, changing nothing. One with any of its events
 * gone (prune.ts) can't be told, so isn't among them.
 */
export async function wrongMarks(database: Database, visit_ids: string[]) {
    if (visit_ids.length === 0) {
        return []
    }
    const summed = summedOf(database, visit_ids)
    return await database
        .with(summed)
        .select({ id: analytics_visits.id, robot: ROBOT })
        .from(analytics_visits)
        .innerJoin(summed, eq(analytics_visits.id, summed.visit_id))
        .where(WRONG)
}

/**
 * Puts `robot` right on the visits among `visit_ids` where it's wrong
 * (`wrongMarks`), changing nothing else of them, and answers each it
 * changed with what it is now. Called in a transaction.
 */
export async function markRobots(database: Database, visit_ids: string[]) {
    // Only those that look wrong are held, and judged again once they are
    const ids = (await wrongMarks(database, visit_ids)).map(({ id }) => id)
    if (ids.length === 0) {
        return []
    }
    await lockVisits(database, ids)
    const summed = summedOf(database, ids)
    return await database
        .with(summed)
        .update(analytics_visits)
        .set({ robot: ROBOT })
        .from(summed)
        .where(and(eq(analytics_visits.id, summed.visit_id), WRONG))
        .returning({ id: analytics_visits.id, robot: analytics_visits.robot })
}

// Holds the visits until the transaction ends, in one order, so two that
// change the same ones take turns. As an update holds them, which lets a
// row that names a visit be added meanwhile: `for update` wouldn't, and two
// that had each added one would wait for each other.
async function lockVisits(database: Database, visit_ids: string[]) {
    await database
        .select({ id: analytics_visits.id })
        .from(analytics_visits)
        .where(inArray(analytics_visits.id, visit_ids))
        .orderBy(asc(analytics_visits.id))
        .for("no key update")
}

// What the events of each of `visit_ids` say, a row a visit with any
function summedOf(database: Database, visit_ids: string[]) {
    return database.$with("summed").as(
        database
            .select({
                visit_id: events.visit_id,
                started_at: sql`min(${events.occurred_at})`.as("started_at"),
                ended_at: sql`${LAST_EVENT_AT}`.as("ended_at"),
                views: countOf("view").as("views"),
                clicks: countOf("click").as("clicks"),
                gone_at_once: goneAtOnce.as("gone_at_once"),
                on_robot_screen: onRobotScreen.as("on_robot_screen"),
                on_no_iphones_screen: onNoIphonesScreen.as(
                    "on_no_iphones_screen"
                ),
                never_seen: neverSeen.as("never_seen"),
                did_apps_own: didAppsOwn.as("did_apps_own"),
                landing_path: ofLanding(sql`${events.path}`).as("landing_path"),
                exit_path:
                    sql`(array_agg(${events.path} order by ${events.occurred_at} desc, ${events.id} desc) filter (where ${events.name} = 'view'))[1]`.as(
                        "exit_path"
                    ),
                referrer: ofLanding(property("referrer")).as("referrer"),
                utm_source: ofLanding(property("utm_source")).as("utm_source"),
                utm_medium: ofLanding(property("utm_medium")).as("utm_medium"),
                utm_campaign: ofLanding(property("utm_campaign")).as(
                    "utm_campaign"
                ),
                utm_term: ofLanding(property("utm_term")).as("utm_term"),
                utm_content: ofLanding(property("utm_content")).as(
                    "utm_content"
                ),
                ad_network: ofLanding(ad_network).as("ad_network")
            })
            .from(events)
            .where(inArray(events.visit_id, visit_ids))
            .groupBy(events.visit_id)
    )
}

// One of `summed`'s columns, by its name, written out with `summed` before
// it: Drizzle writes a CTE's column into an update's SET by its name alone,
// which there is the visit's own column of the same name
function summedColumn(name: string) {
    return sql`${sql.identifier("summed")}.${sql.identifier(name)}`
}

// Whether a visit joined to its row of `summed` is a robot's
const ROBOT = isRobot({
    gone_at_once: summedColumn("gone_at_once"),
    on_robot_screen: summedColumn("on_robot_screen"),
    on_no_iphones_screen: summedColumn("on_no_iphones_screen"),
    never_seen: summedColumn("never_seen"),
    did_apps_own: summedColumn("did_apps_own"),
    started_at: summedColumn("started_at"),
    ended_at: summedColumn("ended_at")
})

// Whether its mark isn't what the rule says, on a visit whose events are
// all still kept: the first of them is when it started
const WRONG = sql`(${ROBOT} <> ${analytics_visits.robot} and ${summedColumn("started_at")} <= ${analytics_visits.started_at})`
