import { useMutation, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { Button, buttonVariants } from "@/frontend/components/primitives/button"
import { BusinessMark } from "@/frontend/components/site/business-mark"
import {
    LoginForm,
    TeamCause,
    whatWentWrong
} from "@/frontend/components/site/login-form"
import { RetrySession } from "@/frontend/components/site/session"
import {
    logOut,
    sessionQuery,
    useSession,
    type Verified,
    verifyLogin
} from "@/frontend/queries/auth"
import { failureOf } from "@/frontend/queries/failures"
import {
    LOGIN_LANDING,
    landingAfterFailedLink,
    landingAfterLogin,
    ownPath
} from "@/utilities/schemas/auth"

export const Route = createFileRoute("/login")({
    head: () => ({
        meta: [{ title: "Login" }, { name: "robots", content: "noindex" }]
    }),
    component: LoginPage
})

const heading =
    "text-balance font-heading font-semibold text-3xl tracking-tight"

/**
 * Where the team logs in, and where a login link lands, as
 * /login#<token>, or /login?to=<page>#<token> for a login email asked for
 * on a page of the admin, or a link someone on the team made to text
 * (backend/users/routes.ts). The token rides in the fragment,
 * which a browser never sends to a server, so the page stays prerendered.
 * It's spent only when the visitor presses "Finish logging in", never as
 * the page loads: a mail scanner or a messaging app's preview that opens the
 * link, even one that runs the page's script, spends nothing, and a link
 * someone else sent can't log this browser in without a press. That press
 * is the only one: the visitor lands on the link's page, or the admin,
 * logged in. Once someone's in, the screens behind login are under /admin
 * (routes/admin/).
 */
function LoginPage() {
    const session = useSession()
    const link = useMutation(verifyLogin)
    const leave = useMutation(logOut)
    const navigate = useNavigate()
    const queries = useQueryClient()
    // A link's token, waiting for the visitor to finish logging in with
    // it, and the page of the app's own it says to land on, if it says one
    const [waiting, setWaiting] = useState<{
        token: string
        to: string | null
    } | null>(null)
    // The page a link that failed says to land on, which the code lands on
    // in its place
    const [failed_to, setFailedTo] = useState<string | null>(null)

    // Takes the link's token, as the page loads and when a link is opened in
    // a tab that's already here
    useEffect(() => {
        function take() {
            const token = window.location.hash.slice(1)
            if (token === "") {
                return
            }
            // Only a page of this app's own, so the link is never a way to
            // send someone elsewhere logged in
            const to = ownPath(
                new URLSearchParams(window.location.search).get("to")
            )
            // Out of the address bar and the history, so it isn't shared or
            // bookmarked by mistake
            window.history.replaceState(null, "", window.location.pathname)
            link.reset()
            setFailedTo(null)
            setWaiting({ token, to })
        }
        take()
        window.addEventListener("hashchange", take)
        return () => window.removeEventListener("hashchange", take)
    }, [link.reset])

    function finish({ token, to }: { token: string; to: string | null }) {
        link.mutate(
            { token },
            {
                onSuccess: (verified) => {
                    // One of the team lands on the link's page, or the admin;
                    // whoever else the app lets in, on the link's page if it
                    // names one, or here, as the app's own login draws them
                    const landing = landingAfterLogin({
                        team: "user" in verified,
                        to,
                        home: LOGIN_LANDING
                    })
                    if (landing === null) {
                        setWaiting(null)
                    } else {
                        void navigate({ href: landing, replace: true })
                    }
                },
                onError: (error) => void linkFailed(error, { token, to })
            }
        )
    }

    // The link didn't log them in. Someone who's logged in here already and
    // opened a used link goes where it goes, as who they are; anyone else
    // is told what went wrong
    async function linkFailed(
        error: Error,
        { token, to }: { token: string; to: string | null }
    ) {
        const { reason } = failureOf(error)
        const session =
            reason === "no-link"
                ? await queries.fetchQuery(sessionQuery).catch(() => null)
                : null
        const landing = landingAfterFailedLink({
            reason,
            logged_in: session !== null && session.user !== null,
            to,
            home: LOGIN_LANDING
        })
        if (landing === null) {
            setFailedTo(to)
            // Unless they've opened another link here meanwhile
            setWaiting((now) => (now?.token === token ? null : now))
        } else {
            void navigate({ href: landing, replace: true })
        }
    }

    // The code logged someone in: straight to the page of a failed link if it
    // named one, or the admin for someone on the team, keeping this page for
    // anyone with nowhere else to go
    function codeLoggedIn(verified: Verified) {
        const landing = landingAfterLogin({
            team: "user" in verified,
            to: failed_to,
            home: LOGIN_LANDING
        })
        if (landing !== null) {
            void navigate({ href: landing, replace: true })
        }
    }

    // From the press until the link has logged them in, or they're told why
    // it didn't
    const finishing = link.status !== "idle"

    const problem =
        link.error !== null
            ? whatWentWrong(failureOf(link.error))
            : leave.error !== null
              ? "That didn't log you out. Try again in a moment."
              : null
    const cause = link.error === null ? undefined : failureOf(link.error).cause

    return (
        <main className="mx-auto flex min-h-screen max-w-md flex-col gap-10 px-5 pt-6 pb-safe-6 sm:py-10">
            <header>
                <BusinessMark />
            </header>

            <section className="flex flex-col gap-6 sm:mt-10">
                {waiting !== null ? (
                    <>
                        <div className="flex flex-col gap-2">
                            <h1 className={heading}>Finish logging in</h1>
                            <p className="text-pretty text-muted-foreground leading-relaxed">
                                You opened a login link. Finish here to log in
                                on this browser.
                            </p>
                        </div>
                        <Button
                            disabled={finishing}
                            onClick={() => finish(waiting)}
                            className="h-10 w-fit px-4"
                        >
                            {finishing ? "Logging in…" : "Finish logging in"}
                        </Button>
                    </>
                ) : session.status === "unavailable" ? (
                    <>
                        <h1 className={heading}>Check your login</h1>
                        <RetrySession session={session} />
                    </>
                ) : session.status === "logged-in" ? (
                    <>
                        <div className="flex flex-col gap-2">
                            <h1 className={heading}>You're logged in.</h1>
                            <p className="text-muted-foreground">
                                As{" "}
                                <span className="font-medium text-foreground">
                                    {session.user.email}
                                </span>
                                .
                            </p>
                        </div>
                        <Problem text={problem} />
                        <TeamCause cause={cause} />
                        <div className="flex flex-wrap items-center gap-3">
                            <Link
                                to="/admin"
                                className={buttonVariants({
                                    className: "h-10 px-4"
                                })}
                            >
                                Go to the admin
                            </Link>
                            <Button
                                variant="outline"
                                disabled={leave.isPending}
                                onClick={() => leave.mutate()}
                                className="h-10 px-4"
                            >
                                {leave.isPending ? "Logging out…" : "Log out"}
                            </Button>
                        </div>
                    </>
                ) : (
                    <>
                        <div className="flex flex-col gap-2">
                            <h1 className={heading}>Log in</h1>
                            {problem === null ? (
                                <p className="text-pretty text-muted-foreground leading-relaxed">
                                    Enter your email and we'll send you a code
                                    and a link. There's no password.
                                </p>
                            ) : (
                                <>
                                    <Problem text={problem} />
                                    <TeamCause cause={cause} />
                                </>
                            )}
                        </div>
                        <LoginForm
                            to={failed_to ?? undefined}
                            onLoggedIn={codeLoggedIn}
                        />
                    </>
                )}
            </section>
        </main>
    )
}

function Problem({ text }: { text: string | null }) {
    if (text === null) {
        return null
    } else {
        return (
            <p
                role="alert"
                className="text-pretty text-destructive leading-relaxed"
            >
                {text}
            </p>
        )
    }
}
