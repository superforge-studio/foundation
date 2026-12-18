import type { Context } from "hono"
import { deleteCookie, getCookie, setCookie } from "hono/cookie"
import type { CookieOptions } from "hono/utils/cookie"
import { DAY } from "@/utilities/primitives/durations"
import { browser_id } from "@/utilities/schemas/events"
import {
    type VisitorConsent,
    visitor_consent
} from "@/utilities/schemas/visits"
import { secureCookie } from "../auth/logged-in"

// What the app keeps on a visitor's browser, as three first-party cookies
// its server sets, never a script: Safari deletes what a page's script
// stores after a week without a visit, and a page here stores nothing.
// Neither cookie is sent anywhere but this site, and a page's script can't
// read either.
//
// | Cookie            | Holds                          | Set when                                 |
// | ----------------- | ------------------------------ | ---------------------------------------- |
// | `visitor`         | Their lasting ID, a UUID       | The site remembers them (record.ts)      |
// | `visitor_consent` | `given` or `declined`          | They answer the banner                   |
// | `visitor_team`    | `team`, and never who          | One of the team logs in on the browser   |

const VISITOR = "visitor"
const CONSENT = "visitor_consent"
const TEAM = "visitor_team"

/**
 * How long each lasts after it's set or renewed: 400 days, the longest
 * Chrome keeps a cookie. Each batch of a remembered visitor's events
 * renews `visitor`, so it lasts 400 days from their last visit, and each
 * of the team's renews `visitor_team`.
 */
export const COOKIE_LIFETIME = 400 * DAY

// Sent when someone follows a link here, but not with a request another
// site's page makes, and never read by a script
function cookieOptions(context: Context): CookieOptions {
    return {
        httpOnly: true,
        secure: secureCookie(context.req.url),
        sameSite: "Lax",
        path: "/",
        maxAge: COOKIE_LIFETIME / 1000
    }
}

/**
 * The visitor's lasting ID, from their `visitor` cookie: undefined without
 * one, and null with one that isn't an ID's shape, which a remembered
 * visitor's next answer replaces.
 */
export function keptVisitorId(context: Context) {
    const kept = getCookie(context, VISITOR)
    if (kept === undefined) {
        return undefined
    } else {
        const parsed = browser_id.safeParse(kept)
        return parsed.success ? parsed.data : null
    }
}

/** Sets the visitor's `visitor` cookie to `id`, or renews it. */
export function rememberVisitor(context: Context, id: string) {
    setCookie(context, VISITOR, id, cookieOptions(context))
}

/**
 * Follows whether the site remembers a visitor kept as `id`: sets or renews
 * their `visitor` cookie when it does, and clears one they had when it
 * doesn't. Every call that keeps a visitor's events follows the one
 * decision `recordVisit` makes this way: by its answer, once they're kept,
 * as visits/routes.ts does, or, for a call that sets the cookie before it
 * keeps them, by `decideVisitor` (visitors.ts), which `recordVisit`
 * decides with.
 */
export function followAnswer(
    context: Context,
    {
        id,
        kept_id,
        remembered
    }: {
        id: string | null
        kept_id: string | null | undefined
        remembered: boolean
    }
) {
    if (remembered && id !== null) {
        // Set, or renewed for another 400 days
        rememberVisitor(context, id)
    } else if (!remembered && kept_id !== undefined) {
        forgetVisitor(context)
    }
}

/** Clears the visitor's `visitor` cookie. */
export function forgetVisitor(context: Context) {
    deleteCookie(context, VISITOR, {
        path: "/",
        secure: secureCookie(context.req.url)
    })
}

/**
 * What the visitor answered the banner, from their `visitor_consent`
 * cookie, or `unasked` without one, or with one that isn't an answer.
 */
export function keptConsent(context: Context) {
    const parsed = visitor_consent.safeParse(getCookie(context, CONSENT))
    return parsed.success ? parsed.data : "unasked"
}

/** Keeps what the visitor answered the banner in `visitor_consent`. */
export function keepConsent(context: Context, consent: VisitorConsent) {
    setCookie(context, CONSENT, consent, cookieOptions(context))
}

/**
 * Whether one of the team has logged in on this browser, by its
 * `visitor_team` cookie: its visits are the team's, logged in or not.
 */
export function keptTeam(context: Context) {
    return getCookie(context, TEAM) === "team"
}

/**
 * Marks this browser as one the team logs in on, for good: set as one of
 * them logs in (auth/routes.ts), and renewed with each batch of the team's
 * events, whatever the site remembers of its visitors, since it says
 * nothing of a visitor, only that this is the business's own. Logging out
 * leaves it, so the visits after are the team's too. A browser that sets
 * it itself only leaves its own visits out of the reports: it makes no one
 * the team, and isn't counted any less against its network's day.
 */
export function markTeam(context: Context) {
    setCookie(context, TEAM, "team", cookieOptions(context))
}
