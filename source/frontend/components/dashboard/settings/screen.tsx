import type { ComponentType } from "react"
import { useSession } from "@/frontend/queries/auth"
import { type Area, allows, type Permissions } from "@/utilities/permissions"
import { APP_SETTINGS_PARTS } from "../app"
import { Screen, ScreenHeader } from "../layout"
import { BuildYourDashboard } from "../overview/building"
import { NotPermitted } from "../shell"
import { LiveSettings } from "./live"
import { Team } from "./team"

// Settings, which the gear beside who's logged in opens: what the app runs
// on, on one page, a part each, each shown to a role that may read its
// area. The template's parts are the team, as the app's code lists it, and
// the live settings, which change here at once (./live.tsx), and this
// app's own follow them (../app.ts), with how to build the rest of the
// dashboard last (../overview/building.tsx). Most of it is set in the app's
// code, so a change there is a prompt for Claude Code (../prompt.tsx), and
// the API answers each part only to a role that may read it.

/** A part of Settings, beside the team. */
export type SettingsPart = {
    /** Its own name, which keeps it apart from the others, like `team` */
    key: string
    /** The area a role reads to see it (utilities/permissions/) */
    area: Area
    /** What it draws: a section of its own, which asks the API for its data */
    Part: ComponentType
}

// Settings' parts, in order: the template's, this app's own, then how the
// rest of the dashboard is built
const SETTINGS: readonly SettingsPart[] = [
    { key: "team", area: "team", Part: Team },
    { key: "live-settings", area: "settings", Part: LiveSettings },
    ...APP_SETTINGS_PARTS,
    { key: "building", area: "settings", Part: BuildYourDashboard }
]

/**
 * The parts of Settings `permissions` may read. With none, there's no
 * gear, and Settings says why.
 */
export function settingsShownTo(permissions: Permissions) {
    return SETTINGS.filter((part) => allows(permissions, part.area, "read"))
}

/** The screen: each part someone's role may read, or why they see none. */
export function SettingsScreen() {
    const session = useSession()
    if (session.status !== "logged-in") {
        // routes/admin/route.tsx draws the way in until someone is
        return null
    }
    const parts = settingsShownTo(session.permissions)
    if (parts.length === 0) {
        return <NotPermitted name="Settings" />
    }
    return (
        <Screen>
            <ScreenHeader
                title="Settings"
                description="What the app runs on. Most of it is set in its code, so a change is a prompt for Claude Code and a pull request you merge; a live setting changes here, at once."
            />
            {parts.map(({ key, Part }) => (
                <Part key={key} />
            ))}
        </Screen>
    )
}
