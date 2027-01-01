import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import {
    AREA_NAMES,
    allows,
    LEVELS,
    type Permissions
} from "@/utilities/permissions"
import {
    AGENT_SCOPES,
    type AgentScope,
    MCP_PATH
} from "@/utilities/schemas/agents"
import { traceRoutes } from "@/utilities/tracing"
import {
    inBrowser,
    levelFor,
    loggedIn,
    maybeLoggedIn,
    requirementOf
} from "../auth/logged-in"
import { descriptionOf, inputOf } from "../described"
import { answerNotFound, answerUnexpected, tooLarge } from "../failures"
import {
    asMcpFileRead,
    LARGEST_MCP_FILE,
    mcpMediaKind,
    mediaTypeOf,
    unsupportedFormatMessage
} from "../files/send"
import { API_BODY_LIMIT, api, type apiWith } from "../index"
import { requestOrigin } from "../infra"
import { schemaText } from "./schema-text"

// The app's own MCP, at /admin/mcp (`MCP_PATH`, source/server.ts), which
// Claude connects to
// as one of the business's own people, once they've allowed it on the app's
// Allow page (agents/). It's a client of the app's own API, never of the
// database: each tool calls the API in this process with the token Claude
// brought, so Claude can do what that person can through the API, with
// the same checks (workbench/writing-code.md, "Headless"), and no more.
// README.md here has how Claude connects, and the tools.

/** What Claude reads before it uses the tools, at the start of each session */
const INSTRUCTIONS = `This is the business's own app. Start with list_routes to discover the authorized API routes you may call, then use call_api for app operations. You're logged in as the team member who allowed you in, within their role and your scopes: "read" allows GET requests only, and "act" allows non-GET requests (including POST dry runs), except routes restricted to a browser session for personal security, approval, or people-only choices.

- Use authorized API operations through MCP only. Never switch to a browser, public form, or session credentials for app operations, and never delegate that workaround.
- Check broader list_routes results and GET /api/auth/session (which reports your user, effective per-area permissions, and granted scopes) before assuming an action is missing.
- A failure is { error: { reason, message } }: read the reason and explain what happened. A missing listing or 403 browser-only response alone does not mean the person should finish routine work in the app. Keep real approvals, personal security, people-only settings, and business decisions with the person, and never bypass restrictions. When an authorized routine capability is missing, explain the evidence you checked and propose the smallest reusable API and MCP fix the first time, keep the original request open, and resume it safely once verified.
- A listed route alone never grants authority. Use the authority actually granted for the task, and honor all required human decisions and access controls. Do not add another prompt for an already authorized action permitted directly by the app (or for reads and dry runs, which preview without changing data). Ask before sends, deletions, reaching customers, or other consequential or unrequested changes; if further authorization or an app decision is required, ask only for that, then follow the same request.
- To change many rows at once, use a job, never a route called in a loop: GET /api/jobs lists them, POST /api/jobs/:name with { input } (or dry_run: true) is a dry run that previews without writing (as a POST, it still requires act scope and jobs: write), and { input, dry_run: false } starts it. Preview with a dry run first, and confirm consequential bulk changes before starting unless the exact run is already authorized. One that reaches people or costs more than the app's limit starts only once a person approves it on a page of its own: it's refused, 403 needs-approval, with a link. Then always give the person that link, in full, and tell them to open it and click Approve, which starts it. Never say it needs approval without the link, and never retry a pending request: GET /api/jobs/requests/:id, with the request_id you were answered, says what came of it. /api/workflows/runs/:id shows how a run went. A change no job makes is code to write in the codebase, not something to do here.
- For every test or preview link you give a human tester, append tracking_exclude=1 to the direct site page query (?tracking_exclude=1 or &tracking_exclude=1 before any # fragment). When the tester opens it first in their browser and waits for the parameter to disappear, it excludes that browser from visitor reports and ad conversions without granting access. Never use tracking_exclude=1 in ads, customer emails, or prospect links.`

// Returned when list_routes finds no callable route: identical whether a path
// is missing, unpermitted, browser-only, or unauthenticated, so hidden routes
// are never leaked
const NO_MATCHING_ROUTES =
    "No route you may call matched. Visibility can depend on the caller's role, token scopes, or browser-only limits, or no matching route may exist here. Check related routes with a broader list_routes call and check your permissions and scopes with GET /api/auth/session. If an authorized capability is missing, report what you checked and propose a reusable API and MCP fix instead of asking the person to operate the app."

type Api = ReturnType<typeof apiWith>

// The methods a route can have, as call_api takes them
const METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const

/**
 * The MCP, answering at `MCP_PATH`, on this API: the server's, below, or a
 * test's
 */
export function mcpWith(api: Api) {
    // Its request's span named for its route, and the API's calls its tools
    // make in it each a span inside it (utilities/tracing.ts)
    const app = new Hono()
        .use(traceRoutes)
        .notFound(answerNotFound)
        .onError(answerUnexpected)
    return app.all(
        MCP_PATH,
        bodyLimit({ maxSize: API_BODY_LIMIT, onError: tooLarge }),
        async (context) => {
            const authorization = context.req.header("Authorization")
            const origin = requestOrigin(context.req.url)
            const base = new URL(context.req.url).origin

            // Who the token logs in, as the API says: nobody, without one, or
            // with one Infra didn't sign for this app
            const session =
                authorization === undefined
                    ? null
                    : await api.request(`${base}/api/auth/session`, {
                          headers: { Authorization: authorization }
                      })
            if (session?.status === 503) {
                // Infra's keys couldn't be fetched to check the token: Claude
                // tries again, keeping its connection
                return context.json(
                    {
                        error: {
                            reason: "unavailable" as const,
                            message:
                                "This token can't be checked right now. Try again in a minute."
                        }
                    },
                    503,
                    { "Cache-Control": "no-store", "Retry-After": "30" }
                )
            }
            const answered =
                session?.status === 200
                    ? logged_in_session.parse(await session.json())
                    : null
            if (
                answered === null ||
                answered.permissions === null ||
                answered.scopes === null
            ) {
                const challenge = [
                    `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${MCP_PATH}"`,
                    authorization === undefined ? null : 'error="invalid_token"'
                ]
                    .filter((part) => part !== null)
                    .join(", ")
                return context.json(
                    {
                        error: {
                            reason: "logged-out" as const,
                            message:
                                "Connect to this app first: someone on its team logs in through the app's own login, and you're connected once they allow it."
                        }
                    },
                    401,
                    {
                        "Cache-Control": "no-store",
                        "WWW-Authenticate": challenge
                    }
                )
            }

            // A server of this request's own, with nothing kept between
            // requests (MCP's stateless mode), so a deploy loses nothing, and
            // a plain JSON answer to each
            const server = new McpServer(
                { name: "app", title: "This app", version: "1.0.0" },
                { instructions: INSTRUCTIONS }
            )
            registerTools(
                server,
                api,
                base,
                authorization ?? "",
                answered.permissions,
                answered.scopes,
                answered.user
            )
            const transport = new WebStandardStreamableHTTPServerTransport({
                sessionIdGenerator: undefined,
                enableJsonResponse: true
            })
            await server.connect(transport)
            try {
                const response = await transport.handleRequest(context.req.raw)
                response.headers.set("Cache-Control", "no-store")
                return response
            } finally {
                await server.close()
            }
        }
    )
}

// What /api/auth/session answers, of what the MCP needs: who's logged in,
// and what they may do in each area
const logged_in_session = z.object({
    user: z.object({ id: z.string(), email: z.string() }).nullable(),
    permissions: z.record(z.enum(AREA_NAMES), z.enum(LEVELS)).nullable(),
    scopes: z.array(z.enum(AGENT_SCOPES)).nullable()
})

// The tools: the API's routes, and calling one as the person
function registerTools(
    server: McpServer,
    api: Api,
    base: string,
    authorization: string,
    permissions: Permissions,
    scopes: readonly AgentScope[],
    user: z.infer<typeof logged_in_session>["user"]
) {
    server.registerTool(
        "list_routes",
        {
            title: "List the app's routes",
            description:
                "The routes of the app's API under /api that you may call: each one's method and path, with :name for a part of the path to fill in, the area and level it needs, when it's the business's rather than the person's own, what it does, and the JSON body and query it takes, as TypeScript-like types (`?` optional, `uuid` a UUID string). call_api calls one. `path` narrows it to the routes under a path, like /api/users; omit `path` or broaden it to inspect related routes. Visibility depends on the caller's role, token scopes, and browser-only limits, and routes with no login check (like starting a login) aren't listed.",
            inputSchema: {
                path: z
                    .string()
                    .optional()
                    .describe(
                        "Only the routes whose path starts with this, like /api/users"
                    )
            },
            annotations: { readOnlyHint: true, openWorldHint: false }
        },
        async ({ path }) => {
            // Each route's handlers, by its method and path: a route is
            // listed when one of them names its area and the person's role
            // reaches it, or says it's someone's own (`loggedIn`,
            // `maybeLoggedIn`), and none of them is `inBrowser`, which no
            // token gets past
            const handlers = new Map<string, unknown[]>()
            for (const route of api.routes) {
                // `ALL` is middleware for every method, never a route of its own
                if (
                    METHODS.some((each) => each === route.method) &&
                    (path === undefined || route.path.startsWith(path))
                ) {
                    const key = `${route.method} ${route.path}`
                    handlers.set(key, [
                        ...(handlers.get(key) ?? []),
                        route.handler
                    ])
                }
            }
            const routes: string[] = []
            for (const [key, list] of handlers) {
                const method = key.split(" ")[0] ?? ""
                const requirement = list
                    .map((each) => requirementOf(each))
                    .find((each) => each !== undefined)
                const someones = list.some(
                    (each) => each === loggedIn || each === maybeLoggedIn
                )
                if (list.includes(inBrowser)) {
                    // Only a person in a browser
                } else if (requirement !== undefined) {
                    const level = requirement.level ?? levelFor(method)
                    if (allows(permissions, requirement.area, level)) {
                        routes.push(
                            routeText(
                                `${key} (${requirement.area}: ${level})`,
                                list
                            )
                        )
                    }
                } else if (someones) {
                    routes.push(routeText(key, list))
                }
            }
            return text(
                routes.length === 0
                    ? NO_MATCHING_ROUTES
                    : routes.sort().join("\n")
            )
        }
    )

    server.registerTool(
        "call_api",
        {
            title: "Call the app's API",
            description:
                "Calls an authorized route as the person who allowed you in and returns its result. GET requests work with read access; non-GET requests (including POST dry runs) require act scope and the route's permissions.",
            inputSchema: {
                method: z.enum(METHODS),
                path: z
                    .string()
                    .startsWith("/api/")
                    .describe(
                        "The route's path with its parts filled in, like /api/users"
                    ),
                query: z
                    .record(z.string(), z.string())
                    .optional()
                    .describe("Query parameters, for a route that takes them"),
                body: z
                    .unknown()
                    .optional()
                    .describe("The JSON body, for a route that takes one")
            },
            annotations: { openWorldHint: false }
        },
        async ({ method, path, query, body }) => {
            // The API refuses it too; this keeps a read-only connection
            // from the routes anyone may call, like starting a login
            if (method !== "GET" && !scopes.includes("act")) {
                return {
                    ...text(
                        `403\n\n${JSON.stringify({
                            error: {
                                reason: "read-only",
                                message:
                                    "This connection only has read scope, which allows GET requests only; non-GET requests (including POST dry runs) require act scope."
                            }
                        })}`
                    ),
                    isError: true
                }
            }
            const url = new URL(path, base)
            for (const [name, value] of Object.entries(query ?? {})) {
                url.searchParams.set(name, value)
            }
            const response = await asMcpFileRead(() =>
                api.request(url.toString(), {
                    method,
                    headers:
                        body === undefined
                            ? { Authorization: authorization }
                            : {
                                  Authorization: authorization,
                                  "Content-Type": "application/json"
                              },
                    body: body === undefined ? undefined : JSON.stringify(body)
                })
            )
            const result = await mcpResultOf(response)
            // What it asked, and as whom. A call the API refuses is logged
            // there, with why and the body it was sent, and what a call was
            // answered never is: one answers a login link (users/routes.ts)
            console.info("Claude called the API", {
                method,
                path: url.pathname,
                query: url.search === "" ? undefined : url.search,
                status: response.status,
                user_id: user?.id,
                user_email: user?.email
            })
            return result
        }
    )
}

function text(value: string): CallToolResult {
    return { content: [{ type: "text", text: value }] }
}

// Formats an API response for MCP: text/JSON as text, supported images as
// MCP image content blocks, and plain errors for redirects, oversized files
// or unsupported binary formats, never leaking a redirect's Location header.
async function mcpResultOf(response: Response): Promise<CallToolResult> {
    if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        return {
            ...text(
                `${response.status}\n\n${JSON.stringify({
                    error: {
                        reason: "redirect",
                        message:
                            "This route redirects instead of returning content directly, so it can't be read here."
                    }
                })}`
            ),
            isError: true
        }
    } else if (response.status >= 400) {
        const answered = await response.text()
        return {
            ...text(`${response.status}\n\n${answered}`),
            isError: true
        }
    }
    const content_type = response.headers.get("content-type")
    const mime = mediaTypeOf(content_type)
    if (mime === "") {
        const answered = await response.text()
        return {
            ...text(`${response.status}\n\n${answered}`),
            isError: false
        }
    }
    const kind = mcpMediaKind(content_type)
    if (kind === null) {
        await response.body?.cancel()
        return {
            ...text(
                `415\n\n${JSON.stringify({
                    error: {
                        reason: "unsupported-format",
                        message: unsupportedFormatMessage(content_type)
                    }
                })}`
            ),
            isError: true
        }
    }
    const read = await readBytesUpTo(response, LARGEST_MCP_FILE)
    if (!read.ok) {
        return {
            ...text(
                `413\n\n${JSON.stringify({
                    error: {
                        reason: "too-large",
                        message:
                            "This file is too large to read directly here (at most 5 MB)"
                    }
                })}`
            ),
            isError: true
        }
    } else if (kind === "image") {
        return {
            content: [
                { type: "text", text: `${response.status} ${mime}` },
                {
                    type: "image",
                    data: Buffer.from(read.data).toString("base64"),
                    mimeType: mime
                }
            ],
            isError: false
        }
    } else {
        const answered = new TextDecoder().decode(read.data)
        return {
            ...text(`${response.status}\n\n${answered}`),
            isError: false
        }
    }
}

async function readBytesUpTo(
    response: Response,
    limit: number
): AsyncOperationResult<Uint8Array, "too-large"> {
    const length = response.headers.get("content-length")
    if (length !== null && Number(length) > limit) {
        await response.body?.cancel()
        return { ok: false, error: "too-large" }
    }
    if (response.body === null) {
        return { ok: true, data: new Uint8Array(0) }
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
        while (true) {
            const { done, value } = await reader.read()
            if (done) {
                break
            }
            total += value.byteLength
            if (total > limit) {
                await reader.cancel()
                return { ok: false, error: "too-large" }
            }
            chunks.push(value)
        }
    } finally {
        reader.releaseLock()
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
    }
    return { ok: true, data: bytes }
}

/** The server's MCP, on its API */
export const mcp = mcpWith(api)

// A route as list_routes shows it: its line, then what it does and what
// it takes, each on a line of its own under it, from its handlers
// (../described.ts): its JSON body and query, never its path's parts,
// which its path names
function routeText(line: string, handlers: unknown[]) {
    const lines = [line]
    const description = handlers
        .map((each) => descriptionOf(each))
        .find((each) => each !== undefined)
    if (description !== undefined) {
        lines.push(`  ${description}`)
    }
    for (const target of ["json", "query"] as const) {
        const input = handlers
            .map((each) => inputOf(each))
            .find((each) => each?.target === target)
        if (input !== undefined) {
            lines.push(
                `  ${target === "json" ? "body" : "query"}: ${schemaText(input.schema)}`
            )
        }
    }
    return lines.join("\n")
}
