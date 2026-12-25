import { Activity, type ReactNode, useState } from "react"
import { Button } from "@/frontend/components/primitives/button"
import {
    FrameSession,
    type LoggedInSession,
    type Session,
    sessionKey
} from "@/frontend/queries/auth"

type Unavailable = Extract<Session, { status: "unavailable" }>

/**
 * Keep only a screen already opened here. While the check is unavailable,
 * Activity hides it and disconnects its effects, including keyboard
 * shortcuts. A different person or role gets a new screen. The caller
 * removes this component altogether on logout.
 */
export function SessionContent({
    session,
    render
}: {
    session: LoggedInSession | Unavailable
    render: (confirmed: LoggedInSession) => ReactNode
}) {
    const [last, setLast] = useState(
        session.status === "logged-in" ? session : null
    )
    if (
        session.status === "logged-in" &&
        (last?.user !== session.user ||
            last.permissions !== session.permissions)
    ) {
        setLast(session)
    }
    const confirmed = session.status === "logged-in" ? session : last
    if (confirmed === null) {
        return null
    }
    return (
        <Activity
            key={sessionKey(confirmed)}
            mode={session.status === "unavailable" ? "hidden" : "visible"}
        >
            <FrameSession value={confirmed}>{render(confirmed)}</FrameSession>
        </Activity>
    )
}

/** A failed session check says nothing about who's logged in. */
export function RetrySession({ session }: { session: Unavailable }) {
    return (
        <>
            <p
                role="alert"
                className="text-pretty text-muted-foreground leading-relaxed"
            >
                We couldn't check whether you're logged in. Keep this page open
                and choose Retry.
            </p>
            <Button
                type="button"
                data-track="session-retry"
                disabled={session.retrying}
                onClick={session.retry}
                className="h-10 w-fit px-4"
            >
                {session.retrying ? "Checking…" : "Retry"}
            </Button>
        </>
    )
}
