import { LayoutDashboard } from "lucide-react"
import type { Area } from "@/utilities/permissions"
import { APP_NAVIGATION } from "./app"
import { homeOf, type Navigation } from "./shell"

// The admin's sections, which its sidebar moves between. They're apart
// from the frame (./shell.tsx), which everything in this folder draws
// with, so a screen or a part of Settings that imports the frame never
// imports this app's own sections back through it (./app.ts).

// The template's one section, in a group of its own with no name. On a
// phone it's the first tab until the app has marked four sections of its
// own, which take the bar whole
const OVERVIEW: Navigation = [
    {
        sections: [
            {
                to: "/admin",
                name: "Overview",
                icon: LayoutDashboard,
                exact: true,
                phone: "if-room"
            }
        ]
    }
]

/**
 * Where /admin opens when it isn't the Overview: the first of this app's
 * own sections marked `home` (./app.ts), by its address, which
 * routes/admin/index.tsx sends /admin to. Undefined, as the template
 * ships: the admin opens on the Overview.
 */
export const ADMIN_HOME = homeOf(APP_NAVIGATION)

/**
 * The admin's sections: the Overview, where /admin opens
 * (routes/admin/index.tsx), then this app's own, in their groups
 * (./app.ts). An app that opens the admin on a section of its own
 * (`ADMIN_HOME`) has no Overview, since /admin is no longer it. Settings
 * and the account aren't sections: they're the gear and the name at the
 * sidebar's foot.
 */
export const ADMIN_NAVIGATION: Navigation = [
    ...(ADMIN_HOME === undefined ? OVERVIEW : []),
    ...APP_NAVIGATION
]

/**
 * The admin's section an address is in, and so the area it shows: the
 * section with an area whose address it is or starts with. Undefined for
 * an address in none, like the Overview's, Settings' (which checks its
 * own parts, ./settings/screen.tsx) or the account's.
 */
export function adminSectionAt(
    pathname: string
): { name: string; area: Area } | undefined {
    for (const { sections } of ADMIN_NAVIGATION) {
        for (const section of sections) {
            if (
                section.area !== undefined &&
                (pathname === section.to ||
                    pathname.startsWith(`${section.to}/`))
            ) {
                return { name: section.name, area: section.area }
            }
        }
    }
    return undefined
}
