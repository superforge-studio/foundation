import { desc, eq, inArray } from "drizzle-orm"
import { z } from "zod"
import type { Database } from "@/database"
import { setting_changes, users } from "@/database/schema"
import type { LiveSetting, LiveSettings } from "@/utilities/settings/live"

// Reading the live settings (README.md here): each one's newest change,
// which is its value, and its history, newest first. Every value is read
// through its setting's schema, and one that no longer fits is read as the
// default, never answered as the value.

/**
 * JSON as it's answered: a value, a default or a schema. Typed as nothing
 * in particular, since a recursive type of JSON is deeper than the typed
 * client can follow; the admin reads each through its setting's schema.
 */
function json(value: unknown): unknown {
    return value
}

/** How many of a setting's changes its history answers, newest first. */
export const HISTORY_LENGTH = 200

/**
 * A value read through its setting's schema: what it parsed to, or why it
 * doesn't fit, in words.
 */
export function readValue(
    definition: LiveSetting,
    value: unknown
): OperationResult<unknown, string> {
    const parsed = definition.schema.safeParse(value)
    if (parsed.success) {
        return { ok: true, data: parsed.data }
    } else {
        return { ok: false, error: z.prettifyError(parsed.error) }
    }
}

// A change's row, with who made it
const columns = {
    id: setting_changes.id,
    key: setting_changes.key,
    value: setting_changes.value,
    note: setting_changes.note,
    through: setting_changes.through,
    changed_at: setting_changes.changed_at,
    user_id: users.id,
    user_name: users.name,
    user_email: users.email
}

type ChangeRow = {
    id: string
    key: string
    value: unknown
    note: string | null
    through: (typeof setting_changes.$inferSelect)["through"]
    changed_at: Date
    user_id: string | null
    user_name: string | null
    user_email: string | null
}

/** A change as the API answers it. */
export function answeredChange(definition: LiveSetting, row: ChangeRow) {
    const read = row.value === null ? null : readValue(definition, row.value)
    return {
        id: row.id,
        // Null for a change back to the default
        value: row.value === null ? null : json(row.value),
        // Whether the value fits the setting's schema now, so it can be
        // restored: a default always does
        fits: read === null || read.ok,
        note: row.note,
        through: row.through,
        changed_at: row.changed_at,
        changed_by:
            row.user_id === null
                ? null
                : {
                      id: row.user_id,
                      name: row.user_name,
                      email: row.user_email ?? ""
                  }
    }
}

export type AnsweredChange = ReturnType<typeof answeredChange>

/** The newest change to each of `keys` that has one: its value. */
export async function newestChanges(
    database: Database,
    keys: readonly string[]
): Promise<ChangeRow[]> {
    if (keys.length === 0) {
        return []
    }
    return await database
        .selectDistinctOn([setting_changes.key], columns)
        .from(setting_changes)
        .leftJoin(users, eq(users.id, setting_changes.user_id))
        .where(inArray(setting_changes.key, [...keys]))
        .orderBy(setting_changes.key, desc(setting_changes.changed_at))
}

/**
 * Every live setting, in the order the code lists them: what it does, its
 * type as JSON Schema, its default, the value it has now and its last
 * change, with why that value isn't used when it no longer fits.
 */
export async function listSettings(
    database: Database,
    definitions: LiveSettings
) {
    const newest = new Map(
        (await newestChanges(database, Object.keys(definitions))).map((row) => [
            row.key,
            row
        ])
    )
    return Object.entries(definitions).map(([key, definition]) => {
        const row = newest.get(key)
        const read =
            row === undefined || row.value === null
                ? null
                : readValue(definition, row.value)
        const default_value = json(definition.default)
        return {
            key,
            name: definition.name ?? null,
            description: definition.description,
            lines: definition.lines ?? null,
            unit: definition.unit ?? null,
            // Whether only a person logged in themselves may change it
            people_only: definition.people_only ?? false,
            schema: json(
                z.toJSONSchema(definition.schema, { unrepresentable: "any" })
            ),
            default: default_value,
            value: read?.ok ? json(read.data) : default_value,
            is_default: read === null || !read.ok,
            // Why the value set isn't the one used
            problem:
                read === null || read.ok
                    ? null
                    : `The value set no longer fits, so the default is used: ${read.error}`,
            last_change:
                row === undefined ? null : answeredChange(definition, row)
        }
    })
}

/** A setting's changes, newest first, the latest `HISTORY_LENGTH`. */
export async function settingHistory(
    database: Database,
    key: string,
    definition: LiveSetting
) {
    const rows = await database
        .select(columns)
        .from(setting_changes)
        .leftJoin(users, eq(users.id, setting_changes.user_id))
        .where(eq(setting_changes.key, key))
        .orderBy(desc(setting_changes.changed_at))
        .limit(HISTORY_LENGTH)
    return rows.map((row) => answeredChange(definition, row))
}
