import { eq, max, sql } from "drizzle-orm"
import type { Database } from "@/database"
import { setting_changes, users } from "@/database/schema"
import { isStorable } from "@/utilities/schemas/text"
import type {
    LiveSettings,
    SettingChangeThrough
} from "@/utilities/settings/live"
import { announce } from "../live/announce"
import { answeredChange, readValue } from "./read"

// Changing a live setting (README.md here): a new row in setting_changes,
// never an update, so the table is its history, with the change announced
// on the `live` channel in the same transaction, so every server process
// reads the new value the moment it's saved, and every admin open on
// Settings reads it again.

/** Why a change was refused. */
export type ChangeRefused =
    | { reason: "not-found" }
    | { reason: "does-not-fit"; message: string }

/**
 * Sets `key` to `value`, or back to its default with `value` null, as
 * `user_id`, through `through`, with why (`note`). A value that doesn't fit
 * the setting's schema, or that Postgres can't keep, is refused, saying
 * why; one that fits is kept as the schema parsed it. Answers the change.
 */
export async function changeSetting(
    database: Database,
    definitions: LiveSettings,
    change: {
        key: string
        value: unknown
        note: string | null
        user_id: string
        through: SettingChangeThrough
    }
): AsyncOperationResult<ReturnType<typeof answeredChange>, ChangeRefused> {
    const definition = Object.hasOwn(definitions, change.key)
        ? definitions[change.key]
        : undefined
    if (definition === undefined) {
        return { ok: false, error: { reason: "not-found" } }
    }

    // The value as the setting's schema reads it, or null for the default
    let value: unknown = null
    if (change.value !== null) {
        const read = readValue(definition, change.value)
        if (!read.ok) {
            return {
                ok: false,
                error: {
                    reason: "does-not-fit",
                    message: `That doesn't fit ${change.key}: ${read.error}`
                }
            }
        } else if (read.data === null || read.data === undefined) {
            // Null stands for the default, so no value may be it
            return {
                ok: false,
                error: {
                    reason: "does-not-fit",
                    message: `A value of ${change.key} can't be null: restore its default instead`
                }
            }
        } else if (!storableJson(read.data)) {
            return {
                ok: false,
                error: {
                    reason: "does-not-fit",
                    message: "That has text the database can't keep"
                }
            }
        } else {
            value = read.data
        }
    }

    const row = await database.transaction(async (transaction) => {
        // One change to a key at a time, so each is later than the one
        // before, even within the same millisecond: its newest row is its
        // value
        await transaction.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`setting_changes:${change.key}`}))`
        )
        const [latest] = await transaction
            .select({ at: max(setting_changes.changed_at) })
            .from(setting_changes)
            .where(eq(setting_changes.key, change.key))
        const now = new Date()
        const changed_at =
            latest !== undefined &&
            latest.at !== null &&
            latest.at.getTime() >= now.getTime()
                ? new Date(latest.at.getTime() + 1)
                : now
        const [inserted] = await transaction
            .insert(setting_changes)
            .values({
                key: change.key,
                // Drizzle keeps a JavaScript null as SQL's, the default
                value,
                user_id: change.user_id,
                through: change.through,
                note: change.note,
                changed_at
            })
            .returning({ id: setting_changes.id })
        if (inserted === undefined) {
            throw new Error("A setting's change wasn't kept")
        }
        await announce(transaction, { kind: "settings", id: change.key })
        const [kept] = await transaction
            .select({
                id: setting_changes.id,
                key: setting_changes.key,
                value: setting_changes.value,
                note: setting_changes.note,
                through: setting_changes.through,
                changed_at: setting_changes.changed_at,
                user_id: users.id,
                user_name: users.name,
                user_email: users.email
            })
            .from(setting_changes)
            .leftJoin(users, eq(users.id, setting_changes.user_id))
            .where(eq(setting_changes.id, inserted.id))
        if (kept === undefined) {
            throw new Error("A setting's change wasn't read back")
        }
        return kept
    })
    return { ok: true, data: answeredChange(definition, row) }
}

// Whether Postgres's jsonb can keep every string in `value`, its keys too
// (utilities/schemas/text.ts)
function storableJson(value: unknown): boolean {
    if (typeof value === "string") {
        return isStorable(value)
    } else if (Array.isArray(value)) {
        return value.every(storableJson)
    } else if (typeof value === "object" && value !== null) {
        return Object.entries(value).every(
            ([key, each]) => isStorable(key) && storableJson(each)
        )
    } else {
        return true
    }
}
