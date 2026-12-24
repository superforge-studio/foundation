import { useLocation } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { BusinessMark } from "@/frontend/components/site/business-mark"
import { LoginForm } from "@/frontend/components/site/login-form"
import { ownPath } from "@/utilities/schemas/auth"

// What the admin shows before its frame: while it finds out who's logged
// in, and the way in for someone who isn't. Each shows at the address that
// was opened, never sending anyone elsewhere, so logging in lands them
// where they meant to go.

/**
 * The dashboard while it finds out who's logged in: its shape, not a
 * spinner, the sidebar on a computer and the tabs along a phone's bottom.
 */
export function DashboardLoading() {
    return (
        <div
            aria-hidden
            className="flex h-dvh flex-col pt-[env(safe-area-inset-top)] md:flex-row"
        >
            <div className="hidden w-[calc(15rem+env(safe-area-inset-left))] shrink-0 border-r bg-sidebar md:block" />
            <div className="flex flex-1 flex-col gap-4 p-8">
                <div className="h-8 w-1/2 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
                <div className="h-48 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />
            </div>
            {/* As tall as the tabs: 56 pixels, and the home indicator's
                inset under them, which `box-content` adds to the height */}
            <div className="box-content h-14 shrink-0 border-t bg-sidebar pb-[env(safe-area-inset-bottom)] md:hidden" />
        </div>
    )
}

/**
 * Someone who opens the dashboard without logging in: the way in, here.
 * The code they type logs them in where they are, and the email's link
 * brings them back to the same page.
 */
export function DashboardLogin({ heading }: { heading: string }) {
    const { pathname, searchStr } = useLocation()
    return (
        <Notice heading={heading}>
            <p className="text-pretty text-muted-foreground leading-relaxed">
                Enter your email and we'll send you a code and a link. There's
                no password.
            </p>
            <LoginForm to={ownPath(`${pathname}${searchStr}`) ?? undefined} />
        </Notice>
    )
}

// A page of its own, under the business's mark: a heading and what's under it
export function Notice({
    heading,
    children
}: {
    heading: string
    children: ReactNode
}) {
    return (
        // layout-exception: a page of its own, before the admin's frame
        <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-10 px-5 pt-6 pb-safe-6 sm:py-10">
            <header>
                <BusinessMark />
            </header>
            <section className="flex flex-col gap-6 sm:mt-10">
                {/* layout-exception: the page's own title, outside the frame */}
                <h1 className="text-balance font-heading font-semibold text-3xl tracking-tight">
                    {heading}
                </h1>
                {children}
            </section>
        </main>
    )
}
