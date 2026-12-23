import { createFileRoute } from "@tanstack/react-router"
import { JobApproval } from "@/frontend/components/dashboard/approve"
import { useSession } from "@/frontend/queries/auth"
import { allows } from "@/utilities/permissions"

/**
 * Where a person approves one job someone asked for that needs it
 * (backend/jobs/), or declines it: what the link in every such refusal
 * opens. Only the request's ID is in its address, never what was asked. No
 * section of the admin, so nothing in the sidebar opens it.
 */
export const Route = createFileRoute("/admin/approve/$request_id")({
    head: () => ({ meta: [{ title: "Approve a job · Admin" }] }),
    component: Approve
})

function Approve() {
    const { request_id } = Route.useParams()
    const session = useSession()
    if (session.status !== "logged-in") {
        // route.tsx draws the way in until someone is
        return null
    }
    return (
        <JobApproval
            key={request_id}
            request_id={request_id}
            user_id={session.user.id}
            may_approve={allows(session.permissions, "jobs", "write")}
        />
    )
}
