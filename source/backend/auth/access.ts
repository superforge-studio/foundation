import {
    type Grant,
    granted,
    TEAM_ROLES,
    type TeamRole
} from "@/utilities/permissions"
import { team_phone, user_slug } from "@/utilities/schemas/users"

export { TEAM_ROLES, type TeamRole }

/**
 * The template's: what the team and its roles are, and the checks on them.
 * Who's on it, and what each role may do, are this app's own, in ./app.ts
 * (`ACCESS`), which the owner's setup fills in. They're code rather than
 * Railway variables or rows someone adds on a screen, so a dev server logs
 * in the way production does, and the team only changes with a commit.
 * Every route sees them on `context.var.access`, and a test can hand its
 * own (backend/tests/support/api.ts).
 */
export type Access = {
    /**
     * The team, the owner first: the only users there are, and the only
     * people who log in. Adding someone here lets them log in from the next
     * deploy. Taking them off deactivates them as the server starts,
     * ending their sessions and API tokens, while what they did keeps
     * pointing at them; listing them again with the same slug brings them
     * back, as a new address does, once Infra has ended Claude's
     * connections as them (backend/users/sync.ts).
     */
    team: readonly TeamEntry[]
    /**
     * What each role may do, area by area (utilities/permissions/):
     * `everything`, or a level for each area the role may use, the rest
     * being `none`. Every route that names an area checks it, and the
     * dashboard leaves out what someone can't use.
     */
    roles: Readonly<Record<TeamRole, Grant>>
}

/** One of the business's own people, as ACCESS lists them. */
export type TeamEntry = {
    /**
     * Who they are to the code, which never changes and is never given to
     * anyone else: lowercase words joined by hyphens, like `ada` or
     * `nick-r`. Their row follows it, so a new address changes their row
     * rather than making a new one, and ends every way in their old one
     * had: their sessions, their API tokens and Claude's connections. So
     * someone new gets a slug of their own, never the one of the person
     * they replace.
     */
    slug: string
    first_name: string
    last_name: string
    /** The address they log in with, in any case: it's compared lowercased. */
    email: string
    /** Their role (`TEAM_ROLES`): a `member` when it's left out. */
    role?: TeamRole
    /**
     * Their cell, in E.164 (`+15125550143`), if they want the app to ring
     * or text them: the template sends nothing to it, and shows it to the
     * team, on Settings and their own account. A feature that calls or
     * texts the team reads it here, on `context.var.user` for whoever's
     * logged in, or `phoneOf()` for anyone listed, rather than a number
     * of its own.
     */
    phone?: string
}

/** A listed person's address, as their row keeps it: trimmed and lowercased. */
export function addressOf(listed: TeamEntry) {
    return listed.email.trim().toLowerCase()
}

/** The team member listed with `email`, if anyone is. */
export function listedByEmail(access: Access, email: string) {
    const address = email.trim().toLowerCase()
    return access.team.find((listed) => addressOf(listed) === address)
}

/** The team member listed with `slug`, if anyone is. */
export function listedBySlug(access: Access, slug: string) {
    return access.team.find((listed) => listed.slug === slug)
}

/**
 * The team member a row is, if the list has it as it is: its slug, with
 * its address. A row whose slug is listed with another address is no
 * one's, so whatever its old address let in stops counting at the deploy
 * that changes it, before the server's start ends it (users/sync.ts). Every
 * check of who's asking asks this.
 */
export function listedAs(access: Access, row: { slug: string; email: string }) {
    const listed = listedBySlug(access, row.slug)
    if (listed === undefined || addressOf(listed) !== row.email) {
        return undefined
    } else {
        return listed
    }
}

/** A listed person's name, as the app shows it. */
export function nameOf(listed: TeamEntry) {
    return `${listed.first_name.trim()} ${listed.last_name.trim()}`.trim()
}

/** A listed person's role. */
export function roleOf(listed: TeamEntry): TeamRole {
    return listed.role ?? "member"
}

/** A listed person's phone, in E.164, or null when they have none listed. */
export function phoneOf(listed: TeamEntry) {
    return listed.phone ?? null
}

/** What someone in `role` may do, in every area. */
export function permissionsOf(access: Access, role: TeamRole) {
    return granted(access.roles[role])
}

/**
 * What the list says of someone, which their row doesn't keep: their
 * name, their first and last names, their role and their phone. A
 * logged-in team member carries these from the list, so a change to it
 * holds from the next request.
 */
export function listing(listed: TeamEntry) {
    return {
        name: nameOf(listed),
        first_name: listed.first_name.trim(),
        last_name: listed.last_name.trim(),
        role: roleOf(listed),
        phone: phoneOf(listed)
    }
}

/**
 * What's wrong with a list, or an empty array when nothing is: a slug
 * that isn't lowercase words joined by hyphens, a slug or an address
 * listed twice, or a phone that isn't in E.164. The sync refuses a list that has any
 * (backend/users/sync.ts), and a test checks ACCESS, so a mistake fails
 * `pnpm check` rather than a deploy.
 */
export function problemsWith(access: Access) {
    const problems: string[] = []
    const slugs = new Set<string>()
    const emails = new Set<string>()
    for (const listed of access.team) {
        const email = listed.email.trim().toLowerCase()
        if (!user_slug.safeParse(listed.slug).success) {
            problems.push(`"${listed.slug}" isn't a slug`)
        }
        if (slugs.has(listed.slug)) {
            problems.push(`The slug "${listed.slug}" is listed twice`)
        }
        if (emails.has(email)) {
            problems.push(`${email} is listed twice`)
        }
        if (
            listed.phone !== undefined &&
            !team_phone.safeParse(listed.phone).success
        ) {
            problems.push(
                `${listed.slug}'s phone, "${listed.phone}", isn't in E.164, like +15125550143`
            )
        }
        slugs.add(listed.slug)
        emails.add(email)
    }
    return problems
}
