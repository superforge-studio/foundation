import { Hono } from "hono"
import { z } from "zod"
import {
    live_setting_key,
    type SettingChangeThrough,
    setting_change_note
} from "@/utilities/settings/live"
import { type LoggedInWith, permitted } from "../auth/logged-in"
import type { ApiEnvironment } from "../context"
import { described } from "../described"
import { failure, validated } from "../failures"
import { changeSetting } from "./change"
import { listSettings, settingHistory } from "./read"

// A setting's key in a path
const key_path = z.object({ key: live_setting_key })

// Why a change was made, empty being no reason
const note = setting_change_note
    .nullish()
    .transform((given) => (given === undefined || given === "" ? null : given))

// A value set: any JSON but null, which stands for the default
const setting_value = z.object({
    value: z
        .unknown()
        .refine((value) => value !== null && value !== undefined, {
            message: "Restore the default with DELETE instead"
        }),
    note
})

// How a request logged in, as a change records it
const THROUGH: Record<LoggedInWith, SettingChangeThrough> = {
    session: "browser",
    agent: "claude",
    token: "api-token"
}

/**
 * The live settings, under /api/settings (README.md here), for a role that
 * reaches the `settings` area: each one the code lists, its value and its
 * history, and setting one, or putting it back to its default, which takes
 * effect in every server process at once. Claude and an API token set one
 * as the person who allowed it, with `act`.
 */
export const settingRoutes = new Hono<ApiEnvironment>()
    // Every live setting: what it does, its type as JSON Schema, its
    // default, its value now and its last change
    .get(
        "/settings",
        described(
            "Every live setting: what it does, its type as JSON Schema, its default, its value now and its last change."
        ),
        permitted("settings"),
        async (context) => {
            const settings = await listSettings(
                context.var.database,
                context.var.live_settings.definitions
            )
            return context.json({ settings }, 200)
        }
    )

    // A setting's changes, newest first
    .get(
        "/settings/:key/changes",
        described("A live setting's changes, newest first."),
        permitted("settings"),
        validated("param", key_path),
        async (context) => {
            const { key } = context.req.valid("param")
            const { definitions } = context.var.live_settings
            const definition = Object.hasOwn(definitions, key)
                ? definitions[key]
                : undefined
            if (definition === undefined) {
                return failure(
                    context,
                    404,
                    "not-found",
                    "No live setting has that key"
                )
            }
            const changes = await settingHistory(
                context.var.database,
                key,
                definition
            )
            return context.json({ changes }, 200)
        }
    )

    // Sets a value, checked against the setting's schema, with why
    .put(
        "/settings/:key",
        described(
            "Sets a live setting, checked against its schema, with why. It takes effect at once, with no deploy."
        ),
        permitted("settings"),
        validated("param", key_path),
        validated("json", setting_value),
        async (context) => {
            const { key } = context.req.valid("param")
            const { value, note } = context.req.valid("json")
            const changed = await change(context.var, { key, value, note })
            if (changed.ok) {
                return context.json({ change: changed.data }, 200)
            } else if (changed.error.reason === "not-found") {
                return failure(
                    context,
                    404,
                    "not-found",
                    "No live setting has that key"
                )
            } else {
                return failure(
                    context,
                    400,
                    "does-not-fit",
                    changed.error.message
                )
            }
        }
    )

    // Puts it back to its default, with why (`?note=`)
    .delete(
        "/settings/:key",
        described(
            "Puts a live setting back to its default, with why (`note`)."
        ),
        permitted("settings"),
        validated("param", key_path),
        validated("query", z.object({ note })),
        async (context) => {
            const { key } = context.req.valid("param")
            const { note } = context.req.valid("query")
            const changed = await change(context.var, {
                key,
                value: null,
                note
            })
            if (changed.ok) {
                return context.json({ change: changed.data }, 200)
            } else {
                return failure(
                    context,
                    404,
                    "not-found",
                    "No live setting has that key"
                )
            }
        }
    )

// A change, as whoever's asking, then read into this process's values at
// once, so its next read has it, rather than once the announcement comes
// back round
async function change(
    variables: ApiEnvironment["Variables"] & {
        user: { id: string }
        logged_in_with: LoggedInWith
    },
    given: { key: string; value: unknown; note: string | null }
) {
    const { database, live_settings, user, logged_in_with } = variables
    const through = THROUGH[logged_in_with]
    const changed = await changeSetting(database, live_settings.definitions, {
        ...given,
        user_id: user.id,
        through
    })
    if (changed.ok) {
        console.info("Live setting changed", {
            key: given.key,
            to_default: given.value === null,
            user_id: user.id,
            through
        })
        await live_settings.read(database)
    }
    return changed
}
