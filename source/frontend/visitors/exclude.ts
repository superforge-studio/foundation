import { client } from "@/backend/client"
import { type NotStarted, showNotStarted } from "./not-started"

// Testing mode: a page opened with `?tracking_exclude=1` marks its browser
// as the team's before anything of the page's runs, so a test visit never
// counts (README.md, "The team's own test links").

// How long the server has to answer, so one that never does ends in the
// message rather than in a page that looks ready and isn't
const ANSWER_WITHIN = 20_000

/**
 * Marks this browser when the page's address asks for it, then takes the
 * parameter out of the address. When it can't, a message takes the page's
 * place and this never resolves, so the router that waits for it never
 * starts: no page, no page's script, and nothing recorded. It doesn't throw
 * either, since React would take the message away with the page.
 */
export async function startTestingMode(
    mark = markBrowser,
    show = showNotStarted
) {
    const { documentElement } = document
    const { location, history } = window
    if (!asksForTesting(new URL(location.href))) {
        return
    }
    // Nothing on the page can be pressed until the browser is marked: a
    // link followed before then would open a page that counts
    documentElement.inert = true
    const started = await excludePreview(location.href, mark)
    documentElement.inert = false
    if (started.ok) {
        history.replaceState(history.state, "", started.data)
    } else {
        await show(started.error)
        await new Promise<never>(() => {})
    }
}

/**
 * Marks the browser, and answers `href` without the parameter. The first
 * `mark` sets the HttpOnly cookie, which only the server can see, so a
 * second says whether it came back.
 */
export async function excludePreview(
    href: string,
    mark: () => Promise<boolean>
): AsyncOperationResult<string, NotStarted> {
    try {
        if (!(await mark()) && !(await mark())) {
            console.error("This browser didn't keep the testing cookie")
            return { ok: false, error: "cookies-blocked" }
        }
    } catch (error) {
        console.error("The server didn't mark this browser as a test's", {
            error
        })
        return { ok: false, error: "server-failed" }
    }
    const url = new URL(href)
    url.searchParams.delete("tracking_exclude")
    return { ok: true, data: url.href }
}

/** Whether a page's address asks for testing mode. */
export function asksForTesting(url: URL) {
    return url.searchParams.getAll("tracking_exclude").includes("1")
}

// Has the server mark this browser, and answers whether it already was
async function markBrowser() {
    const response = await client.api.visits.exclude.$post(
        {},
        { init: { signal: AbortSignal.timeout(ANSWER_WITHIN) } }
    )
    if (!response.ok) {
        throw new Error("The server refused", {
            cause: { status: response.status }
        })
    }
    return (await response.json()).established
}
