import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router"
import {
    DashboardLoading,
    DashboardLogin,
    Notice
} from "@/frontend/components/dashboard/gate"
import {
    ADMIN_NAVIGATION,
    adminSectionAt
} from "@/frontend/components/dashboard/navigation"
import { NotificationsPrompt } from "@/frontend/components/dashboard/notifications-prompt"
import { PaletteProvider } from "@/frontend/components/dashboard/palette/palette"
import { settingsShownTo } from "@/frontend/components/dashboard/settings/screen"
import {
    AdminNotFound,
    DashboardFrame,
    NotPermitted,
    shownTo
} from "@/frontend/components/dashboard/shell"
import { roleName } from "@/frontend/components/dashboard/words"
import {
    RetrySession,
    SessionContent
} from "@/frontend/components/site/session"
import { useLive } from "@/frontend/live"
import { useAppNotifications } from "@/frontend/notifications"
import { type SessionUser, useSession } from "@/frontend/queries/auth"
import { allows, type Permissions } from "@/utilities/permissions"

/**
 * The admin, behind login, for the team listed in code
 * (backend/auth/app.ts), the only people who log in: a sidebar down the
 * left (tabs along the bottom on a phone) with the sections someone's role
 * may read, and the screen beside it, each with its own address so Back,
 * refresh and a shared link keep it. It opens on the Overview (index.tsx),
 * or the app's own section marked `home` (components/dashboard/app.ts).
 * ⌘K (Ctrl+K off a Mac) opens the palette from anywhere in it, as does
 * the box at the top of the sidebar, or Search beside a screen's title on
 * a phone: a search over its screens and whatever the app adds
 * (components/dashboard/palette/).
 * Who's logged in, at the sidebar's foot, opens their account here
 * (account.tsx), and the gear beside them opens Settings (settings.tsx),
 * for a role that may read a part of it, the team as the template ships.
 * A section whose area their role can't read shows `NotPermitted`, and an
 * address under it that's no page is answered in the same frame
 * (`AdminNotFound`). It's drawn in the browser, never prerendered
 * (vite.config.ts leaves /admin out), since it's different for everyone,
 * and the API decides who may see what whatever the page shows
 * (`permitted`, backend/auth/logged-in.ts).
 */
export const Route = createFileRoute("/admin")({
    ssr: false,
    head: () => ({
        meta: [{ title: "Admin" }, { name: "robots", content: "noindex" }]
    }),
    pendingComponent: DashboardLoading,
    notFoundComponent: AdminNotFound,
    component: Admin
})

function Admin() {
    const session = useSession()
    const { pathname } = useLocation()
    if (session.status === "loading") {
        return <DashboardLoading />
    } else if (session.status === "logged-out") {
        return <DashboardLogin heading="Log in to the admin" />
    }
    return (
        <>
            <SessionContent
                session={session}
                render={({ user, permissions }) => (
                    <LoggedIn
                        user={user}
                        permissions={permissions}
                        pathname={pathname}
                    />
                )}
            />
            {session.status === "unavailable" && (
                <Notice heading="Check your login">
                    <RetrySession session={session} />
                </Notice>
            )}
        </>
    )
}

// The admin, for whoever's logged in, with its side of notifications
// (frontend/notifications/): the service worker registered, this browser
// kept as theirs, and asking once, if the app's settings say to; and its
// screens kept as the app's data is, read again as it changes
// (frontend/live/)
function LoggedIn({
    user,
    permissions,
    pathname
}: {
    user: SessionUser
    permissions: Permissions
    pathname: string
}) {
    useAppNotifications()
    useLive()
    const section = adminSectionAt(pathname)
    const settings = settingsShownTo(permissions)
    // `data-private`: the admin shows people's names and the business's own
    // data, so a click here never sends the text it showed
    return (
        <div data-private>
            {/* ⌘K, the box at the top of the sidebar and Search on a phone:
                everything their role may read, and the app's own searches
                (components/dashboard/palette/) */}
            <PaletteProvider
                frame={{
                    navigation: shownTo(ADMIN_NAVIGATION, permissions),
                    settings,
                    account: "/admin/account"
                }}
            >
                <DashboardFrame
                    person={{
                        name: user.name,
                        email: user.email,
                        about: roleName(user.role)
                    }}
                    navigation={ADMIN_NAVIGATION}
                    permissions={permissions}
                    account="/admin/account"
                    settings={settings.length > 0}
                >
                    {section === undefined ||
                    allows(permissions, section.area, "read") ? (
                        <Outlet />
                    ) : (
                        <NotPermitted name={section.name} />
                    )}
                </DashboardFrame>
            </PaletteProvider>
            <NotificationsPrompt />
        </div>
    )
}
