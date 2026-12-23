import { createHash } from "node:crypto"
import { z } from "zod"
import { dollars } from "@/utilities/primitives/dollars"
import { LIVE_SETTINGS } from "@/utilities/settings/live"
import type { ApiEnvironment } from "../context"
import type { JobOutside, JobPlan, PreparedJob } from "./define"

// Which starts of a job need a person's approval (README.md, "Approval"):
// one that reaches people, whatever it costs, one expected to cost more
// than the app's limit, and one that doesn't say, or can't. And the most
// one that starts with nobody asked may do. Which stopped runs need
// approval, to run again, is ./again.ts's.

/**
 * What a job says it does outside the app, checked as it's answered: a cost
 * that isn't a number, or is less than nothing, is no answer
 */
export const outside_answer = z.object({
    reaches_people: z.boolean(),
    cost: z.union([z.number().min(0), z.literal("unknown")])
}) satisfies z.ZodType<JobOutside>

/**
 * Why this start of a job needs a person's approval, in words that follow
 * "because", or null when it doesn't. `outside` is what the job says it
 * does outside the app, or null when it doesn't say, and `limit` the most
 * it may cost without asking, in US dollars.
 */
export function whyApproval(outside: JobOutside | null, limit: number) {
    if (outside === null) {
        return "it doesn't say whether it reaches people or what it costs"
    }
    const { reaches_people, cost } = outside
    const spends =
        cost === "unknown"
            ? "costs money it can't estimate"
            : cost > limit
              ? `is expected to cost ${dollars(cost)}, above your ${dollars(limit)} limit`
              : null
    if (reaches_people && spends !== null) {
        return `it reaches people and ${spends}`
    } else if (reaches_people) {
        return "it reaches people"
    } else if (spends !== null) {
        return `it ${spends}`
    } else {
        return null
    }
}

/**
 * How many a job may do with nobody asked: the most whose cost is within
 * `limit`, in US dollars (`setting("job_approval_limit")`). `costOf` is the
 * sum the job's own `outside` makes, so that whatever starts by itself is
 * done in full, and nothing past it: dividing the limit by a price comes out
 * one to either side at some limits, like $4.01 at $0.002 each. It takes a
 * sum that never falls as the count grows.
 */
export function mostFor(limit: number, costOf: (count: number) => number) {
    const pays = (count: number) => costOf(count) <= limit
    // Doubled until it's too many, then narrowed to the last that isn't
    let most = 0
    let over = 1
    while (pays(over)) {
        if (over === Number.MAX_SAFE_INTEGER) {
            return over
        }
        most = over
        over = Math.min(over * 2, Number.MAX_SAFE_INTEGER)
    }
    while (over - most > 1) {
        const between = most + Math.floor((over - most) / 2)
        if (pays(between)) {
            most = between
        } else {
            over = between
        }
    }
    return most
}

/**
 * The most a job may be expected to cost, in US dollars, before a person
 * has to approve it (`job_approval_limit`, utilities/settings/live/), read
 * from the database rather than this process's memory alone, so a limit
 * someone has just lowered holds at once.
 */
export async function approvalLimit({
    database,
    live_settings
}: Pick<ApiEnvironment["Variables"], "database" | "live_settings">) {
    await live_settings.read(database)
    return LIVE_SETTINGS.job_approval_limit.schema.parse(
        live_settings.get("job_approval_limit")
    )
}

/**
 * What a job says this start of it would do outside the app, null when it
 * doesn't say, and why that needs approval (`whyApproval`), null when it
 * doesn't. One whose answer fails, or isn't one, needs approval, as one
 * that doesn't say does, since nobody knows what it would do. `about` says
 * which it is, for the log.
 */
export async function weigh(
    variables: Pick<ApiEnvironment["Variables"], "database" | "live_settings">,
    prepared: PreparedJob,
    about: Record<string, unknown>
): Promise<{ outside: JobOutside | null; why: string | null }> {
    const limit = await approvalLimit(variables)
    try {
        const outside = await prepared.outside(variables.database)
        return { outside, why: whyApproval(outside, limit) }
    } catch (error) {
        console.error("A job couldn't say whether it needs approval", {
            ...about,
            error
        })
        return {
            outside: null,
            why: "it couldn't work out whether it reaches people or what it costs"
        }
    }
}

/**
 * A dry run's own name, the same for the same numbers and words, and
 * another as soon as any of them differs: what a person approves is what
 * runs only while it's the same.
 */
export function dryRunName(
    { summary, changes }: JobPlan,
    outside: JobOutside | null
) {
    const numbers = [
        summary,
        changes,
        outside?.reaches_people ?? null,
        outside?.cost ?? null
    ]
    return createHash("sha256").update(JSON.stringify(numbers)).digest("hex")
}
