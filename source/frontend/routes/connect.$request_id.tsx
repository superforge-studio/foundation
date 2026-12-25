import { useMutation, useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { type ReactNode, useEffect } from "react"
import { Button } from "@/frontend/components/primitives/button"
import { BusinessMark } from "@/frontend/components/site/business-mark"
import {
    UncheckedDenied,
    UncheckedRequest
} from "@/frontend/components/site/connect/unchecked"
import {
    EmailLoginNeeded,
    needsEmailLogin
} from "@/frontend/components/site/email-login-needed"
import { LoginForm } from "@/frontend/components/site/login-form"
import { RetrySession } from "@/frontend/components/site/session"
import {
    allowAgent,
    connectRequestQuery,
    denyAgent
} from "@/frontend/queries/agents"
import { useSession } from "@/frontend/queries/auth"
import { failureOf } from "@/frontend/queries/failures"
import { allows, type Permissions } from "@/utilities/permissions"
import type { AgentAllowed } from "@/utilities/schemas/agents"

// The tab's title until the page knows which app is asking
const TITLE = "Connect an app"

/**
 * The Allow page: where Claude, or another app connecting to the app's MCP,
 * sends someone on the business's team to let it in (backend/agents/). It
 * shows what the app asked for, and sends the browser back to it once they
 * allow or decline it. It names the app once the API has said which it is,
 * and until then, as before they're logged in, says only "the app". An app
 * Infra hasn't checked (`client_checked`, whatever it's called) gets the
 * page that warns of it instead (components/site/connect/unchecked.tsx).
 * Drawn in the browser, never prerendered (vite.config.ts leaves /connect
 * out), since it's someone's own request. Logged out, it logs them in here, by
 * the code the email holds, so they never leave the window the app opened.
 */
export const Route = createFileRoute("/connect/$request_id")({
    ssr: false,
    head: () => ({
        meta: [{ title: TITLE }, { name: "robots", content: "noindex" }]
    }),
    component: Connect
})

function Connect() {
    const { request_id } = Route.useParams()
    const session = useSession()
    if (session.status === "loading") {
        return <Frame>{null}</Frame>
    } else if (session.status === "unavailable") {
        return (
            <Frame>
                <h1 className="text-balance font-heading font-semibold text-3xl tracking-tight">
                    Check your login
                </h1>
                <RetrySession session={session} />
            </Frame>
        )
    } else if (session.status === "logged-out") {
        return (
            <Frame>
                <Heading
                    title="Log in to connect an app"
                    lead="Enter your email, then type the code we send you here. Stay on this page: the app is waiting on it. Only continue if you started this yourself."
                />
                <LoginForm />
            </Frame>
        )
    } else {
        return (
            <Frame>
                <Request
                    key={request_id}
                    request_id={request_id}
                    email={session.user.email}
                    permissions={session.permissions}
                />
            </Frame>
        )
    }
}

function Request({
    request_id,
    email,
    permissions
}: {
    request_id: string
    email: string
    permissions: Permissions
}) {
    const request = useQuery(connectRequestQuery(request_id))
    const allow = useMutation(allowAgent)
    const deny = useMutation(denyAgent)
    const back = (redirect_to: string) => window.location.assign(redirect_to)
    const pending = allow.isPending || deny.isPending || allow.isSuccess
    const failed = allow.error ?? deny.error
    // Kept when the request runs out while the page is open. An app Infra
    // hasn't checked made its name up, so the page never goes by it
    const name = request.data?.client_checked
        ? request.data.client_name
        : undefined
    useTitle(name === undefined ? TITLE : `Connect ${name}`)

    if (deny.isSuccess && deny.data === null) {
        return <UncheckedDenied />
    } else if (request.isPending) {
        return (
            <div
                aria-hidden
                className="h-48 animate-pulse rounded-lg bg-muted motion-reduce:animate-none"
            />
        )
    } else if (needsEmailLogin(request.error)) {
        // Logged in with a link a connected app or an API token made, which
        // can't let an app in: logging out brings the login back to this page
        return (
            <>
                <h1 className="text-balance font-heading font-semibold text-3xl tracking-tight">
                    Log in with your email first
                </h1>
                <EmailLoginNeeded to="let the app in" />
            </>
        )
    } else if (request.isError) {
        const gone = failureOf(request.error).reason === "not-found"
        return (
            <Heading
                title={gone ? "This request has run out" : "That didn't load"}
                lead={
                    gone
                        ? `It was answered already, or waited longer than ten minutes. Go back to ${name ?? "the app"} and connect again.`
                        : "Try again in a minute."
                }
            />
        )
    }

    const { client_name, client_checked, scopes } = request.data
    const allowing = (allowed: AgentAllowed) =>
        allow.mutate(
            { request_id, allowed },
            {
                onSuccess: back,
                // The app isn't one Infra has checked after all: what it
                // says now draws the page that warns of it
                onError: (error) => {
                    if (failureOf(error).reason === "act-not-confirmed") {
                        request.refetch()
                    }
                }
            }
        )
    // Null for an app Infra hasn't checked, which they're never sent to
    const declining = () =>
        deny.mutate(
            { request_id },
            {
                onSuccess: (redirect_to) => {
                    if (redirect_to !== null) {
                        back(redirect_to)
                    }
                }
            }
        )
    if (!client_checked) {
        return (
            <>
                <UncheckedRequest
                    request={request.data}
                    email={email}
                    may_make_login_links={allows(permissions, "team", "write")}
                    pending={pending}
                    onAllow={allowing}
                    onDeny={declining}
                />
                <Failed error={failed} />
            </>
        )
    }
    return (
        <>
            <Heading
                title={`Let ${client_name} in?`}
                lead={`${client_name} will act as you, ${email}: it can see what you see here${scopes.includes("act") ? ", and if you let it, change what you can change, which can include making someone on the team a login link" : ""}. You can disconnect it from your account page whenever you like, which logs out anyone its links logged in.`}
            />
            <div className="flex flex-col gap-3 sm:flex-row">
                {scopes.includes("act") && (
                    <Button
                        className="h-11 px-5"
                        disabled={pending}
                        onClick={() => allowing({ scopes: ["read", "act"] })}
                    >
                        Allow
                    </Button>
                )}
                {scopes.includes("read") && (
                    <Button
                        variant={scopes.includes("act") ? "outline" : "default"}
                        className="h-11 px-5"
                        disabled={pending}
                        onClick={() => allowing({ scopes: ["read"] })}
                    >
                        {scopes.includes("act")
                            ? "Allow reading only"
                            : "Allow"}
                    </Button>
                )}
                <Button
                    variant="ghost"
                    className="h-11 px-5"
                    disabled={pending}
                    onClick={declining}
                >
                    Don't allow
                </Button>
            </div>
            <Failed error={failed} />
        </>
    )
}

function Failed({ error }: { error: Error | null }) {
    if (error === null) {
        return null
    } else {
        return (
            <p role="alert" className="text-destructive text-sm">
                That didn't go through: {failureOf(error).message}
            </p>
        )
    }
}

/**
 * The tab's title while this is shown. It goes back to the page's own after,
 * as when they log out here, unless another page has set its own by then.
 */
function useTitle(title: string) {
    useEffect(() => {
        document.title = title
        return () => {
            if (document.title === title) {
                document.title = TITLE
            }
        }
    }, [title])
}

function Heading({ title, lead }: { title: string; lead: string }) {
    return (
        <div className="flex flex-col gap-2">
            <h1 className="text-balance font-heading font-semibold text-3xl tracking-tight">
                {title}
            </h1>
            <p className="text-pretty text-muted-foreground leading-relaxed">
                {lead}
            </p>
        </div>
    )
}

function Frame({ children }: { children: ReactNode }) {
    return (
        <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-10 px-5 pt-6 pb-safe-6 sm:py-10">
            <header>
                <BusinessMark />
            </header>
            <section className="flex flex-col gap-6 sm:mt-10">
                {children}
            </section>
        </main>
    )
}
