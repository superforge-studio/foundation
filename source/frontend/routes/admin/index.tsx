import { createFileRoute, redirect } from "@tanstack/react-router"
import { OverviewScreen } from "@/frontend/components/dashboard/overview"

/**
 * Where /admin opens: the Overview, the admin's home, which everyone on
 * the team sees whatever their role, the business at a glance as this app
 * lists it, or how to build it until it does
 * (components/dashboard/overview.tsx). An app that opens the admin on a
 * section of its own, marked `home`, sends /admin there instead, in the
 * history's place, so Back skips it (`ADMIN_HOME`,
 * components/dashboard/navigation.ts).
 */
export const Route = createFileRoute("/admin/")({
    // The sections are read as it loads, since a route's options other
    // than its components load with every page of the site, and they bring
    // the admin's frame with them
    beforeLoad: async () => {
        const { ADMIN_HOME } = await import(
            "@/frontend/components/dashboard/navigation"
        )
        // Never the Overview's own address, which would send it to itself
        if (ADMIN_HOME !== undefined && ADMIN_HOME !== "/admin") {
            throw redirect({ to: ADMIN_HOME, replace: true })
        }
    },
    head: () => ({ meta: [{ title: "Overview · Admin" }] }),
    component: OverviewScreen
})
