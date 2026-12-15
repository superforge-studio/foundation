// Which build the running code is, so a page left open across a deploy can
// tell a newer one is out (frontend/new-version.ts): each of the API's
// answers names the build that sent it (`BUILD_HEADER`, backend/index.ts),
// and the page compares it with its own.

// When the build was made, in base 36, set by `define` in vite.config.ts,
// the same in the server's code as in the browser's, and in
// vitest.config.ts for the tests. Unset in a script run from source, which
// nothing built
declare const __BUILD__: string | undefined

/** This code's build, or null where nothing built it. */
export const BUILD: string | null =
    typeof __BUILD__ === "string" ? __BUILD__ : null

/** The header each of the API's answers names its build in. */
export const BUILD_HEADER = "App-Build"

// A build as vite.config.ts names it: a time in milliseconds, in base 36
const STAMP = /^[0-9a-z]{1,12}$/

/**
 * Whether `heard` was built after `ours`. An older one can answer too,
 * from the deployment still serving while a new one takes over, and one
 * that isn't a build's name is never newer.
 */
export function isNewerBuild(heard: string, ours: string | null) {
    if (ours === null || !STAMP.test(heard) || !STAMP.test(ours)) {
        return false
    } else {
        return Number.parseInt(heard, 36) > Number.parseInt(ours, 36)
    }
}
