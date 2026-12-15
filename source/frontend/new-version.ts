import type { QueryClient } from "@tanstack/react-query"
import type { RouterHistory } from "@tanstack/react-router"
import { useSyncExternalStore } from "react"
import { hearBuilds } from "@/backend/client"
import { BUILD, isNewerBuild } from "@/utilities/build"

// A page left open across a deploy runs the build it loaded, which asks
// for chunks of code the deploy took away and for answers in shapes the
// server no longer gives. So every answer from the API names the build
// that sent it (utilities/build.ts), and once one is newer than this
// page's: the admin offers a reload (components/dashboard/new-version.tsx),
// and moving to another page loads the new version. A chunk that won't
// load reloads the page as well (router.tsx).

// Whether a newer build has answered, which stays true until the page
// loads again, and who's watching for it
let out = false
const watchers = new Set<() => void>()

/** Whether a newer build than this page's is out. */
function newVersionOut() {
    return out
}

/** Calls `watcher` once a newer build is out, until the function it returns is called. */
function watchNewVersion(watcher: () => void) {
    watchers.add(watcher)
    return () => {
        watchers.delete(watcher)
    }
}

/** Whether a newer build than this page's is out, for a component. */
export function useNewVersion() {
    return useSyncExternalStore(watchNewVersion, newVersionOut, () => false)
}

/** Loads the page again, into the newest build. */
export function loadNewVersion() {
    window.location.reload()
}

/**
 * From the root route, in the browser: hears each answer's build, and once
 * a newer one is out, makes a move to another page load it, as a link from
 * another site would, unless something is being saved, which carries on in
 * this build rather than being cut off. A move within a page (a search, a
 * filter) and going back stay in this build, since it has their code
 * already. Answers the function that stops it.
 */
export function watchForNewVersion(
    history: RouterHistory,
    queryClient: QueryClient
) {
    const stopHearing = hearBuilds((build) => {
        if (!out && isNewerBuild(build, BUILD)) {
            out = true
            console.info("A newer build is out", { build, ours: BUILD })
            for (const watcher of watchers) {
                watcher()
            }
        }
    })
    const stopBlocking = history.block({
        // No "Leave site?" when the page is closed or reloaded
        enableBeforeUnload: false,
        blockerFn: ({ currentLocation, nextLocation, action }) => {
            if (
                !out ||
                nextLocation.pathname === currentLocation.pathname ||
                queryClient.isMutating() > 0
            ) {
                return false
            } else if (action === "PUSH") {
                window.location.assign(nextLocation.href)
                return true
            } else if (action === "REPLACE") {
                window.location.replace(nextLocation.href)
                return true
            } else {
                return false
            }
        }
    })
    return () => {
        stopHearing()
        stopBlocking()
    }
}
