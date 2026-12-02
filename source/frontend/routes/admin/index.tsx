import { createFileRoute, redirect } from "@tanstack/react-router"
import { ADMIN_HOME } from "@/frontend/components/dashboard/navigation"
import { OverviewScreen } from "@/frontend/components/dashboard/overview"

/**
 * Where /admin opens: the Overview, the admin's home, which everyone on
 * the team sees whatever their role, saying the dashboard is the
 * business's to build, and how (components/dashboard/overview.tsx). An
 * app that opens it on a section of its own, marked `home`, sends /admin
 * there instead, in the history's place, so Back skips it (`ADMIN_HOME`,
 * components/dashboard/navigation.ts).
 */
export const Route = createFileRoute("/admin/")({
    beforeLoad: () => {
        // Never the Overview's own address, which would send it to itself
        if (ADMIN_HOME !== undefined && ADMIN_HOME !== "/admin") {
            throw redirect({ to: ADMIN_HOME, replace: true })
        }
    },
    head: () => ({ meta: [{ title: "Overview · Admin" }] }),
    component: OverviewScreen
})
