import start, { createServerEntry } from "@tanstack/react-start/server-entry"
import { appAnswer, appPageRoute } from "./app"
import { api } from "./backend"
import { oauth } from "./backend/agents/oauth"
import { mcp } from "./backend/mcp"
import { logFailure, logMiss } from "./backend/misses/log"
import { followSettings } from "./backend/settings/values"
import { syncAppTeam } from "./backend/users/sync"
import { startWorkflows } from "./backend/workflows/engine"
import { appManifest, MANIFEST_PATH } from "./utilities/manifest"
import { MCP_PATH } from "./utilities/schemas/agents"
import { nameRequest } from "./utilities/tracing"

// What the Node server runs once it's listening (source/node.ts): the
// team made to follow the list in backend/auth/app.ts
// (backend/users/sync.ts), the live settings' values, read and then kept
// as they change (backend/settings/values.ts), and the workflows' start, with their stop as
// Railway stops the deployment (backend/workflows/engine.ts), and the
// browsers' live streams ended then too (backend/live/listener.ts)
// And the hosts whose every path comes here, past the build's files, which
// the app lists (./app.ts)
export { HOSTS_WITHOUT_FILES } from "./app"
export { stopLive } from "./backend/live/listener"
export { followSettings } from "./backend/settings/values"
export { syncAppTeam } from "./backend/users/sync"
export { startWorkflows, stopWorkflows } from "./backend/workflows/engine"

// A dev server does both as it first loads this, once for its life,
// however many times it loads it again. The build's prerender loads it
// too, and never does, and the tests never load it.
if (import.meta.env.DEV) {
    syncAppTeam()
    followSettings()
    startWorkflows()
}

// The client build's files, every prerendered page among them, never reach
// this: the Node server answers them first (source/node.ts), and so does
// Vite's dev server. So this sees /api, whatever the app answers itself
// (./app.ts), the app's own MCP (/admin/mcp, backend/mcp/) and where Claude
// logs in to it (/.well-known/oauth-* and /oauth/*,
// backend/agents/oauth.ts), the web app manifest (/manifest.webmanifest,
// utilities/manifest.ts), and anything that isn't a page (a 404).
const answer = createServerEntry({
    async fetch(request) {
        const url = new URL(request.url)
        const { pathname } = url
        // The app's own first, for whatever it claims, /api on a host of
        // its own among it; everything it leaves is the template's
        const own = await appAnswer(request, url)
        if (own !== null) {
            return own
        } else if (pathname.startsWith("/api/")) {
            return api.fetch(request)
        } else if (pathname === MCP_PATH) {
            return mcp.fetch(request)
        } else if (
            pathname.startsWith("/oauth/") ||
            pathname.startsWith("/.well-known/oauth-")
        ) {
            return oauth.fetch(request)
        } else if (request.method !== "GET" && request.method !== "HEAD") {
            return refuseForPage(request)
        } else if (pathname === MANIFEST_PATH) {
            return manifest(request)
        } else {
            const route = pageRoute(pathname)
            if (route !== null) {
                nameRequest(request.method, route)
            }
            return start.fetch(request)
        }
    }
})

// The route a page drawn on request is traced as (utilities/tracing.ts):
// the admin's, whichever of its screens, since each is drawn in the
// browser, Claude's Allow page, and whatever the app names of its own
// (./app.ts). Anything else is the not-found page, whose span keeps its
// path alone.
function pageRoute(pathname: string) {
    if (pathname === "/admin" || pathname.startsWith("/admin/")) {
        return "/admin/*"
    } else if (pathname.startsWith("/connect/")) {
        return "/connect/:request_id"
    } else {
        return appPageRoute(pathname)
    }
}

// The web app manifest, which makes the app installable, named as the
// app's settings name the site (utilities/manifest.ts). Kept as the
// build's files are, other than pages: a browser asks again each time, and
// the edge holds it an hour (source/node.ts, `cacheControl`)
function manifest(request: Request) {
    nameRequest(request.method, MANIFEST_PATH)
    return new Response(JSON.stringify(appManifest()), {
        headers: {
            "Content-Type": "application/manifest+json",
            "Cache-Control": "public, max-age=0, s-maxage=3600"
        }
    })
}

// A page is only ever fetched: Start would draw it for a POST too, and
// answer 200, so a webhook sent to a page's address would look delivered
// to whatever sent it, and nothing would know. It's refused and logged
// instead (backend/misses/), which the sender sees too. The app has no
// server functions, which would take a POST (it's headless,
// workbench/writing-code.md), so nothing of Start's needs another method.
function refuseForPage(request: Request) {
    logMiss(request, 405)
    // In the one shape every failure takes (utilities/schemas/failures.ts)
    return Response.json(
        {
            error: {
                reason: "method-not-allowed",
                message: "This address takes only GET and HEAD"
            }
        },
        { status: 405, headers: { Allow: "GET, HEAD" } }
    )
}

// What answers, with each request it misses and each one that fails logged
// (backend/misses/): a webhook sent to the wrong address, a link to a page
// that isn't there, a page or a route that broke. Under /api the API logs
// its own misses (backend/failures.ts), since its routes answer 404 too,
// for what isn't there.
export default createServerEntry({
    async fetch(sent, options) {
        const request = import.meta.env.DEV ? copyable(sent) : sent
        const response = await answer.fetch(request, options)
        if (response.status >= 500) {
            logFailure(request, response.status)
        } else if (
            response.status === 404 &&
            !new URL(request.url).pathname.startsWith("/api/")
        ) {
            logMiss(request, 404)
        }
        return response
    }
})

// A dev server's request with a body, as Node's own Request. Vite's dev
// server hands this srvx's NodeRequest, a lighter one Node's Request can't
// copy: `new Request(request, { body })` throws. Hono's `bodyLimit` copies
// the request once it has read a body with no Content-Length, as a
// DELETE's is, empty, so every DELETE answered 500 (the API's, the MCP's,
// OAuth's and a dev server's upload each have a limit). The Node server's
// requests copy as they are (source/node.ts, @hono/node-server's), so a
// build never does this. A GET or a HEAD has no body, and isn't copied.
function copyable(request: Request) {
    if (request.body === null) {
        return request
    } else {
        // Node's Request needs `duplex` for a body read as it comes, which
        // the DOM's RequestInit doesn't list
        const init: RequestInit & { duplex: "half" } = {
            method: request.method,
            headers: request.headers,
            body: request.body,
            signal: request.signal,
            duplex: "half"
        }
        return new Request(request.url, init)
    }
}
