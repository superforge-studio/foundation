import type { z } from "zod"

// What a live setting is (./index.ts has when a setting is one), in a file
// that imports neither the index nor a list: ./app.ts lists its settings
// with `liveSetting`, and the index spreads that list as it loads, so taking
// it from the index would have the two load each other, and the list missing
// in one order (workbench/commit-and-deploy.md, "When the build reads a
// value too early").

/**
 * A live setting, as the code lists it. Its value is JSON, a string or an
 * object as deep as it needs, never null, which stands for "its default"
 * (`DELETE /api/settings/:key`).
 */
export type LiveSetting<Schema extends z.ZodType = z.ZodType> = {
    /** What it does and where it's read, as the admin and an agent read it */
    description: string
    /** What the admin calls it, when its key alone wouldn't say */
    name?: string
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
     * A number is edited in a short box, and an object or anything else
     * as JSON.
     */
    lines?: "one" | "many"
    /** What a number counts: US dollars, which the admin shows as "$5" */
    unit?: "dollars"
    /**
     * Whether only a person logged in themselves may change it, never
     * Claude, an API token, or a browser logged in with a link one of them
     * made: for a setting that holds what those may do
     */
    people_only?: true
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
