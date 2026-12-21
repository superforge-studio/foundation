import { QueryClient } from "@tanstack/react-query"
import { createRouter as createTanStackRouter } from "@tanstack/react-router"
import { client } from "@/backend/client"
import { NotFound } from "@/frontend/components/states/not-found"
import { routeTree } from "./routeTree.gen"
import { excludePreview } from "./visitors/exclude"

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
    if (typeof window !== "undefined") {
        try {
            const clean = await excludePreview(
                window.location.href,
                async () => {
                    const response = await client.api.visits.exclude.$post()
                    if (!response.ok)
                        throw new Error("Could not mark this browser")
                    return (await response.json()).established
                }
            )
            if (clean !== null)
                window.history.replaceState(window.history.state, "", clean)
        } catch (error) {
            document.body.textContent =
                "Testing mode could not start. Allow site cookies and reload before testing."
            throw error
        }
    }
    return createTanStackRouter({
        routeTree,
        // One query cache per router: per request on the server (the
        // prerender), once for the life of the page in the browser. It's on
        // the context so a route's loader can read it; `__root.tsx`
        // provides it to components.
        context: { queryClient: new QueryClient() },
        scrollRestoration: true,
        defaultPreload: "intent",
        defaultNotFoundComponent: NotFound
    })
}

declare module "@tanstack/react-router" {
    interface Register {
        router: Awaited<ReturnType<typeof getRouter>>
    }
}
