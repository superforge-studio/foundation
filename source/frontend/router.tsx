import { QueryClient } from "@tanstack/react-query"
import { createRouter as createTanStackRouter } from "@tanstack/react-router"
import { NotFound } from "@/frontend/components/states/not-found"
import { routeTree } from "./routeTree.gen"
import { startTestingMode } from "./visitors/exclude"

// A tab open across a deploy asks for a page's code the new build doesn't
// have: load the page again for the new build's, rather than leave its
// navigation failing until a reload. Only once the page has been open a
// while, so code missing from the build itself can't reload it over and
// over, and with nothing kept on the device to tell. Most never get here:
// once the API names a newer build, a move to another page loads it
// (frontend/new-version.ts)
const RELOAD_AFTER_MS = 10_000

if (typeof window !== "undefined") {
    window.addEventListener("vite:preloadError", (event) => {
        if (performance.now() > RELOAD_AFTER_MS) {
            event.preventDefault()
            window.location.reload()
        }
    })
}

export async function getRouter() {
    // Before anything of the page's runs, a loader or an advertising script
    // among them. When testing mode can't start, this never goes on
    if (typeof window !== "undefined") {
        await startTestingMode()
    }
    return createTanStackRouter({
        routeTree,
        // One query cache per router: per request on the server (the
        // prerender), once for the life of the page in the browser. It's on
        // the context so a route's loader can read it; `__root.tsx`
        // provides it to components.
        context: { queryClient: new QueryClient() },
        scrollRestoration: true,
        // A box that scrolls inside the page keeps its place from one
        // address to the next, unless it's marked: one that holds a page of
        // its own at each, like a part of Settings (`Panes`' `slim`), opens
        // at its top, and going back finds it where it was
        scrollToTopSelectors: ["[data-opens-at-top]"],
        defaultPreload: "intent",
        defaultNotFoundComponent: NotFound
    })
}

declare module "@tanstack/react-router" {
    interface Register {
        router: Awaited<ReturnType<typeof getRouter>>
    }
}
