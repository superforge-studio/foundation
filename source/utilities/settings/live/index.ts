import { z } from "zod"
import { storable } from "../../schemas/text"
import { APP_LIVE_SETTINGS } from "./app"

// Relative, like the rest of utilities/settings/

// Live settings: what the app reads while it runs, changed on Settings'
// Live settings or by an agent through the API (`PUT /api/settings/:key`),
// which take effect at once, with no deploy and no Railway variable. Every
// other setting is in code (../index.ts), changed by a pull request.
//
// The code lists each one, here: its key, what it does, its type as a zod
// schema and its default, so an agent reading the code knows what each is,
// and the server refuses a value that doesn't fit. The server keeps each
// value in memory and reads it with `setting(key)` (backend/settings/),
// which answers the default until one is set. The template lists none of
// its own, and this app's own are in ./app.ts. backend/settings/README.md
// has the whole of it.
//
// **A setting is live only if changing it, and changing it back, is
// safe**, and the server reads it at the moment it uses it: a model a
// feature asks, a voice agent's voice, the business's own words in a
// prompt. Not what the browser's bundle reads (the site's title), not what
// deletes data once shortened (how long something is kept), not a privacy
// choice, which goes through a reviewed change, and never a secret: a key
// stays a Railway variable, and a definition has no secret type.

/**
 * A live setting, as the code lists it. Its value is JSON, a string or an
 * object as deep as it needs, never null, which stands for "its default"
 * (`DELETE /api/settings/:key`).
 */
export type LiveSetting<Schema extends z.ZodType = z.ZodType> = {
    /** What it does and where it's read, as the admin and an agent read it */
    description: string
    /**
     * Its type, checked on every write and every read: a value that
     * doesn't fit is refused, and one stored that no longer fits, say once
     * a release changed its type, is read as the default, and logged. It
     * mustn't transform what it's given, since what it answers is what's
     * kept, and read back through it again.
     */
    schema: Schema
    /** What it is until someone sets it, and after they restore it */
    default: z.output<Schema>
    /**
     * How the admin edits it when it's a string: on one line, as a model's
     * name, or on many, as the business's own instructions in a prompt.
     * An object or anything else is edited as JSON.
     */
    lines?: "one" | "many"
}

/**
 * A live setting, its default typed by its schema: what ./app.ts lists
 * each with.
 */
export function liveSetting<Schema extends z.ZodType>(
    setting: LiveSetting<Schema>
) {
    return setting
}

/** Live settings, by their keys. */
export type LiveSettings = Readonly<Record<string, LiveSetting>>

/**
 * What a key looks like: lowercase words joined by underscores, like
 * `claude_model`, which never changes once a value is set under it, since
 * the values are kept by it.
 */
export const live_setting_key = z
    .string()
    .regex(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/)
    .max(80)

/** The template's own: none, since nothing Foundation does fits one. */
const TEMPLATE_LIVE_SETTINGS = {} satisfies LiveSettings

/** Every live setting there is: the template's, then this app's (./app.ts). */
export const LIVE_SETTINGS = {
    ...TEMPLATE_LIVE_SETTINGS,
    ...APP_LIVE_SETTINGS
} satisfies LiveSettings

export type LiveSettingKey = keyof typeof LIVE_SETTINGS & string

/** What `setting(key)` answers for `Key`: its schema's type. */
export type LiveSettingValue<Key extends LiveSettingKey> = z.output<
    (typeof LIVE_SETTINGS)[Key]["schema"]
>

/**
 * How a change was made: in a browser, by Claude through the app's MCP,
 * or by a script with an API token, each as one of the team. The list
 * `setting_changes.through`'s check is made from.
 */
export const SETTING_CHANGE_THROUGH = [
    "browser",
    "claude",
    "api-token"
] as const

export type SettingChangeThrough = (typeof SETTING_CHANGE_THROUGH)[number]

/** Why a change was made, which anyone may give with it. */
export const setting_change_note = storable(z.string().trim().max(1000))
