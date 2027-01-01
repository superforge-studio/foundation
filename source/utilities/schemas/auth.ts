import { z } from "zod"

// What logging in takes, checked the same by the login form before it
// sends and by the routes under /api/auth (backend/auth/routes.ts), which
// check it again whatever the form said. Infra checks an address and a code
// the same way.

/** An email address as the app keeps it: trimmed, lowercased and checked. */
export const email_address = z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email().max(254))

/**
 * A login email's six-digit code, forgiving the spaces a pasted code can
 * carry (`123 456`), matching what Infra checks so a short or long code
 * is caught before it's sent.
 */
export const login_code = z
    .string()
    .transform((value) => value.replace(/\s/g, ""))
    .pipe(
        z.string().regex(/^\d{6}$/, {
            message: "Enter all six digits from the email"
        })
    )

/**
 * A login link's token: what follows `#` in the link the email holds
 * (`/login#<token>`), base64url, 43 characters as Infra makes them,
 * taken from 20 to 200 so Infra, which checks it, is the one to say no.
 */
export const login_token = z.string().regex(/^[\w-]{20,200}$/)

/**
 * What finishes one: the code the visitor typed, with the address it went
 * to, or the token from the link they opened.
 */
export const login_verify = z.union([
    z.object({ email: email_address, code: login_code }),
    z.object({ token: login_token })
])
export type LoginProof = z.infer<typeof login_verify>

/** Where a login lands when nothing says otherwise: the admin. */
export const LOGIN_LANDING = "/admin"

/**
 * Where a login lands once it has succeeded: the page it was asked for
 * (`to`, read with `ownPath`), or `home` for someone on the team (`team`),
 * or null when there's nowhere to send them, which keeps them on the login
 * page.
 */
export function landingAfterLogin<Home extends string | null>({
    team,
    to,
    home
}: {
    team: boolean
    to: string | null
    home: Home
}): string | Home | null {
    return to ?? (team ? home : null)
}

/**
 * Where a login link that failed takes someone this browser is logged in as
 * already: the page the link names (`to`, read with `ownPath`), or `home`,
 * when all that's wrong is that it was used, or ran out (`no-link`), which
 * someone who opens their email's link again meets. Null shows what went
 * wrong instead: to anyone logged out, and for any other failure. They stay
 * who they are, whoever the link was for.
 */
export function landingAfterFailedLink<Home extends string | null>({
    reason,
    logged_in,
    to,
    home
}: {
    reason: string
    logged_in: boolean
    to: string | null
    home: Home
}): string | Home | null {
    return reason === "no-link" && logged_in ? (to ?? home) : null
}

/**
 * `value` as a page of this app's own, like `/admin/needs?view=week`: a
 * path on this origin, with its query and without its fragment, or null
 * for anything else, like `//elsewhere.com`, `/\elsewhere.com` or
 * `https://elsewhere.com`, which a browser would take off this site. What
 * a login link says to land on (`?to=`) is read with this twice: by the
 * route that makes the link, a login email's or one someone on the team
 * makes, and by the login page, which follows it only if it's still the
 * app's own, so the link is never an open redirect.
 */
export function ownPath(value: string | null | undefined): string | null {
    if (
        typeof value !== "string" ||
        !value.startsWith("/") ||
        value.length > OWN_PATH_LONGEST
    ) {
        return null
    }
    // Resolved against an origin no page is ever on, as a browser would
    // resolve it against the page's: anything that leaves it, by a second
    // slash, a backslash or a tab between them, is someone else's
    const url = parsed(value)
    if (url === null || url.origin !== NOWHERE) {
        return null
    }
    // `/.//elsewhere.com` is a path here, but its dots gone, it reads as
    // another site's address
    if (url.pathname.startsWith("//")) {
        return null
    }
    return `${url.pathname}${url.search}`
}

// `value` resolved against NOWHERE, or null if it isn't an address at all.
// Not URL.parse, which Safari has only from 18
function parsed(value: string) {
    try {
        return new URL(value, NOWHERE)
    } catch {
        return null
    }
}

// The origin `ownPath` resolves against, which is never a page's: .invalid
// is reserved (RFC 2606)
const NOWHERE = "https://app.invalid"

// The longest path a login link lands on, well inside the 2,048 Infra
// takes for the whole link
const OWN_PATH_LONGEST = 1000

/**
 * A page of this app's own (`ownPath`), as it's sent: the same path back,
 * or refused, so what was asked for is what the link holds.
 */
export const own_path = z.string().refine((value) => ownPath(value) === value, {
    message: "A path on this app, like /admin, with no fragment"
})

/**
 * What starts a login: the address to email a code and a link to, and the
 * page of this app's own the link lands on, the one they were opening,
 * when there is one.
 */
export const login_start = z.object({
    email: email_address,
    to: own_path.optional()
})

/**
 * What making a login link for one of the team takes: the page it lands
 * on once they've logged in, the admin unless it says.
 */
export const login_link = z.object({ to: own_path.optional() })
