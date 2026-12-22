import { useMutation } from "@tanstack/react-query"
import { cn } from "cn"
import { Button } from "@/frontend/components/primitives/button"
import { logOut } from "@/frontend/queries/auth"
import { failureOf } from "@/frontend/queries/failures"

// When the API refuses something 403 `email-login-needed`: this browser's
// session started from a login link a connected app, like Claude, or an API
// token made, which can't make a login link, an API token or let an app in
// until its person logs in with their email (backend/auth/logged-in.ts's
// `loggedInThemselves`). Every screen that does one of those shows this in
// place of the refusal.

/** Whether a request failed because its person has to log in with their email first */
export function needsEmailLogin(error: Error | null) {
    return error !== null && failureOf(error).reason === "email-login-needed"
}

/**
 * Why they can't, and a way out: logging out, after which the page they're
 * on asks them to log in, with their email and its code, and draws itself
 * again once they have, so they can do it there. `to` is what they asked
 * to do, like "make an API token".
 */
export function EmailLoginNeeded({
    to,
    className
}: {
    to: string
    className?: string
}) {
    const leave = useMutation(logOut)
    return (
        <div role="alert" className={cn("flex flex-col gap-3", className)}>
            <p className="max-w-prose text-pretty text-sm leading-relaxed">
                You logged in with a link a connected app or an API token made.
                To {to}, log in with your email first: log out here, and this
                page asks for it.
            </p>
            <Button
                size="sm"
                variant="outline"
                className="w-fit"
                disabled={leave.isPending}
                onClick={() => leave.mutate()}
            >
                {leave.isPending ? "Logging out…" : "Log out"}
            </Button>
            {leave.error !== null && (
                <p className="text-pretty text-destructive text-sm">
                    That didn't log you out. Try again in a moment.
                </p>
            )}
        </div>
    )
}
