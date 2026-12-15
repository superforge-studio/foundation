import { z } from "zod"

// The team, the business's own people, who are listed in code
// (backend/auth/app.ts), and nobody else logs in: a slug, as the list
// is checked with and the database's check is made from, and a phone.

/**
 * A team member's slug in auth/app.ts: lowercase words joined by hyphens,
 * `ada` or `nick-r`, which the database's check is made from too.
 */
export const USER_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const user_slug = z.string().max(60).regex(USER_SLUG_PATTERN)

/**
 * A team member's phone in auth/app.ts, in E.164: a plus, the country's
 * code, then the number, with nothing between, like `+15125550143`, so
 * whatever rings or texts it never has to guess the country.
 */
export const E164_PATTERN = /^\+[1-9]\d{1,14}$/
export const team_phone = z.string().regex(E164_PATTERN)
