import { createHash } from "node:crypto"
import { eq, inArray, isNull } from "drizzle-orm"
import { nameOf } from "@/backend/auth/access"
import { ACCESS } from "@/backend/auth/app"
import type { Database } from "@/database"
import { api_tokens, login_links, sessions, users } from "@/database/schema"
import { fromNow } from "@/database/time"
import { DAY, HOUR, MINUTE } from "@/utilities/primitives/durations"
import type { Seeder } from "./seed"

// Sample users, their sessions and their API tokens: the team, as
// backend/auth/app.ts lists them, the first logged in now, with three
// tokens, two login links one of them made, and the second with a session
// that has run out, and someone taken off the list, deactivated, whose row
// stays. Their addresses are
// example.com's, which reach nobody.

// The team, made from the list, so the seed's team is the one the code
// says, and the server's start changes none of them
const TEAM = ACCESS.team.map((person, index) => ({
    slug: person.slug,
    email: person.email.trim().toLowerCase(),
    name: nameOf(person),
    logged_in_at: fromNow(-(2 + 43 * index) * DAY),
    created_at: fromNow(-(94 - 3 * index) * DAY)
}))

// The first two of them, whose sample sessions follow
const [FIRST_ON_TEAM, SECOND_ON_TEAM] = TEAM

const SAMPLE_USERS = [
    ...TEAM,
    {
        // Taken off the list, so the server's start deactivated them
        slug: "linus",
        email: "linus@example.com",
        name: "Linus Torvalds",
        deactivated_at: fromNow(-12 * DAY),
        logged_in_at: fromNow(-30 * DAY),
        created_at: fromNow(-80 * DAY)
    }
]

// What the browsers said of themselves
const CHROME_ON_A_MAC =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
const SAFARI_ON_AN_IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"

// Each session by its user, with the token its cookie would hold: its
// SHA-256 is what's kept, as a real session's is (backend/auth/tokens.ts)
const SAMPLE_SESSIONS = [
    ...(FIRST_ON_TEAM === undefined
        ? []
        : [
              {
                  email: FIRST_ON_TEAM.email,
                  token: "sample-session-team",
                  user_agent: CHROME_ON_A_MAC,
                  created_at: fromNow(-12 * DAY),
                  expires_at: fromNow(28 * DAY)
              },
              {
                  email: FIRST_ON_TEAM.email,
                  token: "sample-session-team-phone",
                  user_agent: SAFARI_ON_AN_IPHONE,
                  created_at: fromNow(-31 * DAY),
                  expires_at: fromNow(20 * DAY)
              }
          ]),
    ...(SECOND_ON_TEAM === undefined
        ? []
        : [
              {
                  email: SECOND_ON_TEAM.email,
                  token: "sample-session-team-expired",
                  user_agent: null,
                  created_at: fromNow(-60 * DAY),
                  expires_at: fromNow(-15 * DAY)
              }
          ])
]

/** The sample users, in place of every user there was. */
export const seedUsers: Seeder = async (transaction: Database) => {
    await transaction.delete(users)
    const rows = await transaction
        .insert(users)
        .values(SAMPLE_USERS)
        .returning({ id: users.id })
    return { table: "users", rows: rows.length }
}

/**
 * The team as it is, whom the server's start would have told the rest of
 * the team about when it made them (backend/users/workflows.ts): what the
 * seed starts real runs of, rather than writing DBOS's rows.
 */
export async function teamAdded(database: Database) {
    return await database
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(isNull(users.deactivated_at))
}

/** Their sessions, in place of every session there was. */
export const seedSessions: Seeder = async (transaction: Database) => {
    await transaction.delete(sessions)
    const owners = await transaction
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(
            inArray(
                users.email,
                SAMPLE_SESSIONS.map((session) => session.email)
            )
        )
    const values = SAMPLE_SESSIONS.map((session) => {
        const owner = owners.find((user) => user.email === session.email)
        if (owner === undefined) {
            throw new Error("A sample session's user wasn't seeded")
        }
        return {
            token_hash: createHash("sha256")
                .update(session.token)
                .digest("hex"),
            user_id: owner.id,
            user_agent: session.user_agent,
            created_at: session.created_at,
            expires_at: session.expires_at
        }
    })
    const rows = await transaction
        .insert(sessions)
        .values(values)
        .returning({ token_hash: sessions.token_hash })
    return { table: "auth.sessions", rows: rows.length }
}

// The first on the team's API tokens, one in each state the account
// page shows: in use, never used and running out, and run out. Each is kept
// by its SHA-256, as a real one is, of a token too short to be one, so no
// script logs in with them (backend/auth/api-tokens.ts)
const SAMPLE_API_TOKENS = [
    {
        name: "Nightly export",
        token: "sample-api-token-nightly-export-Q7x2",
        scopes: ["read" as const],
        expires_at: null,
        last_used_at: fromNow(-3 * HOUR - 12 * MINUTE),
        created_at: fromNow(-41 * DAY)
    },
    {
        name: "Zapier",
        token: "sample-api-token-zapier-mR4k",
        scopes: ["read" as const, "act" as const],
        expires_at: fromNow(83 * DAY),
        last_used_at: null,
        created_at: fromNow(-7 * DAY)
    },
    {
        name: "Old import script",
        token: "sample-api-token-old-import-b9Td",
        scopes: ["read" as const, "act" as const],
        expires_at: fromNow(-5 * DAY),
        last_used_at: fromNow(-36 * DAY),
        created_at: fromNow(-95 * DAY)
    }
]

/** The first on the team's API tokens, in place of every token there was. */
export const seedApiTokens: Seeder = async (transaction: Database) => {
    await transaction.delete(api_tokens)
    if (FIRST_ON_TEAM === undefined) {
        return { table: "auth.api_tokens", rows: 0 }
    }
    const [owner] = await transaction
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, FIRST_ON_TEAM.email))
    if (owner === undefined) {
        throw new Error("The sample tokens' user wasn't seeded")
    }
    const rows = await transaction
        .insert(api_tokens)
        .values(
            SAMPLE_API_TOKENS.map(({ token, ...sample }) => ({
                ...sample,
                user_id: owner.id,
                token_hash: createHash("sha256").update(token).digest("hex"),
                preview: token.slice(-4)
            }))
        )
        .returning({ id: api_tokens.id })
    return { table: "auth.api_tokens", rows: rows.length }
}

// Login links the first on the team's Zapier token made, not used yet: one
// still waiting, and one cancelled, as revoking the token that made it
// would (backend/auth/login-links.ts). Each is kept by the SHA-256 of a
// token Infra never made, so no link logs in with them.
const SAMPLE_LOGIN_LINKS = [
    {
        token: "sample-login-link-waiting-Hd3s",
        expires_at: fromNow(20 * HOUR),
        cancelled_at: null,
        created_at: fromNow(-4 * HOUR)
    },
    {
        token: "sample-login-link-cancelled-pW8e",
        expires_at: fromNow(2 * HOUR),
        cancelled_at: fromNow(-HOUR),
        created_at: fromNow(-22 * HOUR)
    }
]

/** Login links the first on the team's token made, in place of every one there was. */
export const seedLoginLinks: Seeder = async (transaction: Database) => {
    await transaction.delete(login_links)
    const [made_through] = await transaction
        .select({ id: api_tokens.id, user_id: api_tokens.user_id })
        .from(api_tokens)
        .where(eq(api_tokens.name, "Zapier"))
    if (made_through === undefined) {
        return { table: "auth.login_links", rows: 0 }
    }
    const rows = await transaction
        .insert(login_links)
        .values(
            SAMPLE_LOGIN_LINKS.map(({ token, ...sample }) => ({
                ...sample,
                token_hash: createHash("sha256").update(token).digest("hex"),
                made_through: made_through.id,
                made_by: made_through.user_id
            }))
        )
        .returning({ token_hash: login_links.token_hash })
    return { table: "auth.login_links", rows: rows.length }
}
