import { hc } from "hono/client"
import { BUILD_HEADER } from "@/utilities/build"
import type { AppType } from "./index"

// Who hears which build each answer came from
const hearers = new Set<(build: string) => void>()

/**
 * Hears the build each of the API's answers came from (`BUILD_HEADER`),
 * until the function it returns is called: how a page left open across a
 * deploy learns a newer build is out (frontend/new-version.ts).
 */
export function hearBuilds(hearer: (build: string) => void) {
    hearers.add(hearer)
    return () => {
        hearers.delete(hearer)
    }
}

/**
 * Typed client for the Hono API, used by the frontend. Same origin, so no
 * base URL. This is the one file in `backend/` the browser may import: it
 * only takes the API's types from `./index`, so no server code comes with it.
 */
export const client = hc<AppType>("/", {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await fetch(input, init)
        const build = response.headers.get(BUILD_HEADER)
        if (build !== null) {
            for (const hearer of hearers) {
                hearer(build)
            }
        }
        return response
    }
})
