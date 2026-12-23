import type { Area } from "./index"

/**
 * What the dashboard calls an area, for one its key doesn't name well: its
 * page has another name, or the key alone doesn't say enough. Any area
 * left out is called by its key, in words ("Files" for `files`). Like:
 *
 *   export const APP_AREA_TITLES = {
 *       usage: "User activity"
 *   } as const satisfies Partial<Record<Area, string>>
 *
 * Only what's shown: the key is what a route and a role name, so a title
 * can change any time.
 */
export const APP_AREA_TITLES = {} as const satisfies Partial<
    Record<Area, string>
>
