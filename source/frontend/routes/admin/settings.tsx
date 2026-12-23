import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import { SettingsScreen } from "@/frontend/components/dashboard/settings/screen"

/**
 * What the app runs on, which the gear beside who's logged in brings
 * someone to, a part at a time, each at an address of its own: `?part=`
 * names it (components/dashboard/settings/screen.tsx). Without one, the
 * first is open beside the list of them, and on a phone the list alone.
 * Each is for a role that may read its area. The template's are the team,
 * the preferences and how to build a new page, and this app's own are
 * among them (components/dashboard/app.ts).
 */
export const Route = createFileRoute("/admin/settings")({
    validateSearch: z.object({
        part: z.string().optional().catch(undefined)
    }),
    head: () => ({ meta: [{ title: "Settings · Admin" }] }),
    component: Settings
})

function Settings() {
    const { part } = Route.useSearch()
    return <SettingsScreen part={part} />
}
