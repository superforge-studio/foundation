import { QueryClient } from "@tanstack/react-query"
import { createRouter as createTanStackRouter } from "@tanstack/react-router"
import { createElement, type ReactNode } from "react"
import { LoadError } from "@/frontend/components/states/load-error"
import { NotFound } from "@/frontend/components/states/not-found"
import { routeTree } from "./routeTree.gen"
import { startTestingMode } from "./visitors/exclude"

// A tab open across a deploy asks for a page's code the new build doesn't
// have: load the page again for the new build's when someone is actually
// opening another page, never on a background preload from hovering a link
// (which would wipe out unsaved edits on a bad connection). Only once the
// page has been open a while, so code missing from the build itself can't
// reload it over and over, and never while offline or saving. Most never
// get here: once the API names a newer build, a move to another page loads
// it (frontend/new-version.ts)
const RELOAD_AFTER_MS = 10_000

type PreloadCheckRouter = {
    state: {
        status: string
        location: { pathname: string }
        resolvedLocation?: { pathname: string }
    }
}

type LazyComponent = ((props: Record<string, unknown>) => ReactNode) & {
    preload?: () => Promise<void> | undefined
}

function isLazyComponent(value: unknown): value is LazyComponent {
    return (
        typeof value === "function" &&
        "preload" in value &&
        typeof value.preload === "function"
    )
}

/**
 * Whether a failed Vite chunk preload should reload the page into a new
 * build: only while actively navigating to another page, online, with no
 * save in flight, and past the initial loop guard.
 */
export function shouldReloadOnPreloadError({
    router,
    mutating,
    online,
    elapsed_ms
}: {
    router: PreloadCheckRouter
    mutating: boolean
    online: boolean
    elapsed_ms: number
}): boolean {
    if (elapsed_ms <= RELOAD_AFTER_MS || !online || mutating) {
        return false
    } else {
        const { status, location, resolvedLocation } = router.state
        return (
            status === "pending" &&
            location.pathname !== resolvedLocation?.pathname
        )
    }
}

let active_preload: {
    router: PreloadCheckRouter
    queryClient: QueryClient
} | null = null
let reloading = false
let listened_window: Window | null = null
const guarded_components = new WeakSet<object>()

function onPreloadError(event: Event) {
    if (reloading) {
        event.preventDefault()
        return
    }
    if (active_preload === null) {
        return
    }
    const online =
        typeof navigator === "undefined" || navigator.onLine !== false
    if (
        shouldReloadOnPreloadError({
            router: active_preload.router,
            mutating: active_preload.queryClient.isMutating() > 0,
            online,
            elapsed_ms: performance.now()
        })
    ) {
        reloading = true
        event.preventDefault()
        window.location.reload()
    }
}

// Wraps TanStack Router's lazyRouteComponent so a failed chunk never reloads
// while offline (or when our preload guard declined). In the browser,
// lazyRouteComponent clears .preload on success and keeps it on failure.
function guardLazyComponent(original: LazyComponent): LazyComponent {
    let failed = false
    const guarded: LazyComponent = (props) => {
        if (reloading) {
            throw new Promise<never>(() => {})
        } else if (typeof original.preload !== "function") {
            return createElement(original, props)
        } else if (failed) {
            throw new Error("This page couldn't load.")
        } else {
            throw guarded.preload?.()
        }
    }
    guarded.preload = async () => {
        failed = false
        await original.preload?.()
        if (!reloading && typeof original.preload !== "function") {
            guarded.preload = undefined
        } else {
            failed = true
        }
    }
    guarded_components.add(guarded)
    return guarded
}

export async function getRouter() {
    // Before anything of the page's runs, a loader or an advertising script
    // among them. When testing mode can't start, this never goes on
    if (typeof window !== "undefined") {
        await startTestingMode()
    }
    const queryClient = new QueryClient()
    const router = createTanStackRouter({
        routeTree,
        // One query cache per router: per request on the server (the
        // prerender), once for the life of the page in the browser. It's on
        // the context so a route's loader can read it; `__root.tsx`
        // provides it to components.
        context: { queryClient },
        scrollRestoration: true,
        // A box that scrolls inside the page keeps its place from one
        // address to the next, unless it's marked: one that holds a page of
        // its own at each, like a part of Settings (`Panes`' `slim`), opens
        // at its top, and going back finds it where it was
        scrollToTopSelectors: ["[data-opens-at-top]"],
        defaultPreload: "intent",
        defaultErrorComponent: LoadError,
        defaultNotFoundComponent: NotFound
    })
    if (typeof window !== "undefined") {
        reloading = false
        active_preload = { router, queryClient }
        for (const { options } of Object.values(router.routesById ?? {})) {
            for (const [key, value] of Object.entries(options ?? {})) {
                if (
                    options !== undefined &&
                    isLazyComponent(value) &&
                    !guarded_components.has(value)
                ) {
                    Reflect.set(options, key, guardLazyComponent(value))
                }
            }
        }
        if (listened_window !== window) {
            if (
                listened_window !== null &&
                typeof listened_window.removeEventListener === "function"
            ) {
                listened_window.removeEventListener(
                    "vite:preloadError",
                    onPreloadError
                )
            }
            window.addEventListener("vite:preloadError", onPreloadError)
            listened_window = window
        }
    }
    return router
}

declare module "@tanstack/react-router" {
    interface Register {
        router: Awaited<ReturnType<typeof getRouter>>
    }
}
