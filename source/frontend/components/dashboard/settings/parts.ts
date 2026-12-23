import type { ComponentType } from "react"
import { type Area, allows, type Permissions } from "@/utilities/permissions"
import { nameOfKey } from "../words"

// What a part of Settings is, how the parts are grouped and listed, and
// which of them an address opens. Pure, so tests/settings.test.ts runs it
// in Node; ./screen.tsx has the template's parts and draws them.

/**
 * The groups Settings lists its parts in, in order. A part that names none
 * is one of the business's own.
 */
export const SETTINGS_GROUPS = [
    "People",
    "Your business",
    "This app",
    "Add pages"
] as const

export type SettingsGroup = (typeof SETTINGS_GROUPS)[number]

/**
 * A part of Settings. Its `key`, its `area` and what it draws are all it
 * needs: listed without the rest, it's in "Your business", named for its
 * key.
 */
export type SettingsPart = {
    // Its name in the address, `?part=team`: lowercase words joined by
    // hyphens, a part's own
    key: string
    // What the list, the palette and `PartSection` call it. Its key's words
    // unless it says, so `booking-hours` is "Booking hours"
    name?: string
    // The group it's listed in: "Your business" unless it says
    group?: SettingsGroup
    // Other words the palette finds it by, which aren't shown: what it was
    // called before, or what's in it that its name doesn't say
    also_called?: readonly string[]
    // The area a role reads to see it (utilities/permissions/)
    area: Area
    // A few words on how it stands now, like "3 people", under its name
    // where the list has the screen to itself, as on a phone. Null while
    // it isn't known
    Line?: ComponentType
    // What it draws, open: a `PartSection` (./part.tsx), which asks the API
    // for its data
    Part: ComponentType
    // What its rows' ids start with, like `page-`, when a link opens
    // Settings on one of them: an address that ends in such an id and names
    // no part opens this one
    rows?: string
}

/** A part as it's listed, with the name and the group it goes by. */
export type ListedPart = SettingsPart & { name: string; group: SettingsGroup }

function listed(part: SettingsPart): ListedPart {
    return {
        ...part,
        name: part.name ?? nameOfKey(part.key),
        group: part.group ?? "Your business"
    }
}

/**
 * The parts `permissions` may read, in the order they're listed: group by
 * group, and in each, as `parts` has them.
 */
export function partsShownTo(
    parts: readonly SettingsPart[],
    permissions: Permissions
): ListedPart[] {
    const shown = parts
        .filter((part) => allows(permissions, part.area, "read"))
        .map(listed)
    return groupsOf(shown).flatMap((group) => group.parts)
}

/** The parts in their groups, leaving out a group with nothing in it. */
export function groupsOf(parts: readonly ListedPart[]) {
    return SETTINGS_GROUPS.map((group) => ({
        group,
        parts: parts.filter((part) => part.group === group)
    })).filter((each) => each.parts.length > 0)
}

/** What an address of Settings opens. */
export type Opened =
    // It names no part
    | { kind: "none" }
    | { kind: "part"; part: ListedPart }
    // It names one this role can't read, which is said, by its name
    | { kind: "not-permitted"; name: string }
    // It names one there isn't
    | { kind: "missing" }

/**
 * What an address opens, of all the `parts` there are, for someone with
 * `permissions`: the part it names (`asked`), or the one whose row it ends
 * in (`hash`). Never another in its place.
 */
export function openedBy({
    parts,
    permissions,
    asked,
    hash
}: {
    parts: readonly SettingsPart[]
    permissions: Permissions
    asked: string | undefined
    hash: string
}): Opened {
    const part = parts.find((each) =>
        asked === undefined
            ? each.rows !== undefined && hash.startsWith(each.rows)
            : each.key === asked
    )
    if (part === undefined) {
        return { kind: asked === undefined ? "none" : "missing" }
    } else if (allows(permissions, part.area, "read")) {
        return { kind: "part", part: listed(part) }
    } else {
        return { kind: "not-permitted", name: listed(part).name }
    }
}
