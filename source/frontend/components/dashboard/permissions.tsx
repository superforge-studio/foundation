import { cn } from "cn"
import type { TeamRole } from "@/backend/auth/access"
import {
    AREA_NAMES,
    AREA_TITLES,
    AREAS,
    type Area,
    type Level,
    type Permissions
} from "@/utilities/permissions"
import { card } from "./layout"
import { nameOfKey, roleName } from "./words"

// What a role lets someone do, as the admin shows it: on their account,
// and each role on the team in Settings. The levels are the API's, which
// it checks on every route whatever this shows (utilities/permissions/).

/** What each level means, as a person reads it. */
const LEVEL_WORDS: Record<Level, string> = {
    none: "Can't see",
    read: "Can see",
    write: "Can see and change"
}

/** Each area of the app, what it covers, and how much these allow of it. */
export function AreaLevels({ permissions }: { permissions: Permissions }) {
    return (
        <dl className={cn(card, "flex flex-col divide-y text-sm")}>
            {AREA_NAMES.map((area) => (
                <div key={area} className="flex items-baseline gap-6 px-4 py-3">
                    {/* It wraps before what they may do in it moves under
                        it, so every one of those is on the right */}
                    <dt className="min-w-0 flex-1">
                        <AreaName area={area} />
                    </dt>
                    <dd
                        className={cn("shrink-0", levelLook(permissions[area]))}
                    >
                        {LEVEL_WORDS[permissions[area]]}
                    </dd>
                </div>
            ))}
        </dl>
    )
}

/**
 * Each area of the app, and how much each of these roles may do in it: a
 * table with a column a role, where there's the room, and otherwise, as on
 * a phone, each area with the roles under it, so a business with several
 * never has a table to scroll sideways.
 */
export function RoleLevels({ roles }: { roles: readonly RoleGiven[] }) {
    return (
        <>
            <RoleTable roles={roles} />
            <dl className={cn(card, "divide-y text-sm @lg:hidden")}>
                {AREA_NAMES.map((area) => (
                    <div key={area} className="flex flex-col gap-2 px-4 py-3">
                        <dt>
                            <AreaName area={area} />
                        </dt>
                        {roles.map(({ role, permissions }) => (
                            <dd
                                key={role}
                                className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3"
                            >
                                <span className="text-muted-foreground">
                                    {roleName(role)}
                                </span>
                                <span className={levelLook(permissions[area])}>
                                    {LEVEL_WORDS[permissions[area]]}
                                </span>
                            </dd>
                        ))}
                    </div>
                ))}
            </dl>
        </>
    )
}

type RoleGiven = { role: TeamRole; permissions: Permissions }

// The table, in a box of its own that scrolls sideways if it must
function RoleTable({ roles }: { roles: readonly RoleGiven[] }) {
    return (
        <div className={cn(card, "hidden overflow-x-auto @lg:block")}>
            <table className="w-full text-sm">
                <thead>
                    <tr className="border-b text-left text-muted-foreground text-xs">
                        <th scope="col" className="px-4 py-2.5 font-medium">
                            Area
                        </th>
                        {roles.map(({ role }) => (
                            <th
                                key={role}
                                scope="col"
                                className="px-4 py-2.5 font-medium"
                            >
                                {roleName(role)}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody className="divide-y">
                    {AREA_NAMES.map((area) => (
                        <tr key={area}>
                            <th
                                scope="row"
                                className="px-4 py-3 text-left align-top font-normal"
                            >
                                <AreaName area={area} />
                            </th>
                            {roles.map(({ role, permissions }) => (
                                <td
                                    key={role}
                                    className={cn(
                                        "min-w-30 px-4 py-3 align-top",
                                        levelLook(permissions[area])
                                    )}
                                >
                                    {LEVEL_WORDS[permissions[area]]}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    )
}

// An area by its title, or by its key in words, and what it covers under it
function AreaName({ area }: { area: Area }) {
    return (
        <>
            <span className="block font-medium">
                {AREA_TITLES[area] ?? nameOfKey(area)}
            </span>
            <span className="block text-pretty text-muted-foreground text-xs">
                {AREAS[area]}
            </span>
        </>
    )
}

// What a role can't see is said quieter
function levelLook(level: Level) {
    return level === "none" ? "text-muted-foreground" : "text-foreground"
}
