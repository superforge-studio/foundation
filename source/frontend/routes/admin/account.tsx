import { createFileRoute } from "@tanstack/react-router"
import { AccountPanel } from "@/frontend/components/dashboard/account"
import { Screen, ScreenHeader } from "@/frontend/components/dashboard/layout"
import { useSession } from "@/frontend/queries/auth"

/** Someone's own account, whatever their role: one screen of the admin. */
export const Route = createFileRoute("/admin/account")({
    head: () => ({ meta: [{ title: "Your account · Admin" }] }),
    component: Account
})

function Account() {
    const session = useSession()
    if (session.status !== "logged-in") {
        // route.tsx draws the way in until someone is
        return null
    }
    const { user, permissions } = session
    return (
        <Screen>
            <ScreenHeader
                title="Your account"
                description={`Logged in as ${user.email}.`}
            />
            <AccountPanel key={user.id} user={user} permissions={permissions} />
        </Screen>
    )
}
