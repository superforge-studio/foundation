import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { z } from "zod"
import { ACCESS } from "@/backend/auth/app"
import { standInAgentToken } from "@/backend/infra"
import { mcpWith } from "@/backend/mcp"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { defineWorkflow } from "@/backend/workflows/define"
import { WORKFLOWS } from "@/backend/workflows/index"
import { users } from "@/database/schema"
import type { AgentScope } from "@/utilities/schemas/agents"
import { api_failure } from "@/utilities/schemas/failures"

// End-to-end tests of the MCP guidance and responses an authorized MCP client
// sees on isolated fixtures: discovery, allowed calls, restricted access
// without leaking hidden routes, dry runs, and protected browser-only actions

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
    vi.restoreAllMocks()
})

const ADA = "ada@example.com"
const RESOURCE = "http://localhost/admin/mcp"

type Setup = Awaited<ReturnType<typeof testApi>>

const tool_text_part = z.object({ type: z.literal("text"), text: z.string() })

const session_answer = z.object({
    user: z.object({ email: z.string() }).nullable(),
    permissions: z.record(z.string(), z.string()).nullable(),
    scopes: z.array(z.string()).nullable()
})

const dry_run_answer = z.object({
    dry_run: z.literal(true),
    needs_approval: z.boolean()
})

// The ID of the listed team member at `email`
async function userIdOf(setup: Setup, email: string) {
    const [user] = await setup.database
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
    if (user === undefined) {
        throw new Error(`No user row for ${email}`)
    }
    return user.id
}

// Connects an authorized MCP SDK client to `setup.api` for `email`
async function connectClient(
    setup: Setup,
    options: { email?: string; scopes?: AgentScope[] } = {}
) {
    const token = await standInAgentToken({
        user_id: await userIdOf(setup, options.email ?? ADA),
        resource: RESOURCE,
        scopes: options.scopes
    })
    const mcp = mcpWith(setup.api)
    const client = new Client({ name: "mcp-guidance-test", version: "1.0.0" })
    await client.connect(
        new StreamableHTTPClientTransport(new URL(RESOURCE), {
            fetch: async (url, init) => await mcp.request(url, init),
            requestInit: { headers: { Authorization: `Bearer ${token}` } }
        })
    )
    return client
}

// Joins text parts returned by an MCP tool call
function toolText(result: Awaited<ReturnType<Client["callTool"]>>) {
    const parts = Array.isArray(result.content) ? result.content : []
    return parts
        .map((part) => {
            const parsed = tool_text_part.safeParse(part)
            return parsed.success ? parsed.data.text : ""
        })
        .join("\n")
}

// Splits a call_api text reply (`<status>\n\n<body>`) into its HTTP status and
// parsed JSON body
function callApiAnswer(result: Awaited<ReturnType<Client["callTool"]>>) {
    const raw = toolText(result)
    const split = raw.indexOf("\n\n")
    if (split === -1) {
        throw new Error(`Unexpected call_api answer: ${raw}`)
    }
    const status = Number(raw.slice(0, split))
    const body: unknown = JSON.parse(raw.slice(split + 2))
    return { status, body }
}

describe("MCP instructions and tool metadata", () => {
    test("initialize instructions and tool descriptions cover discovery, dry runs, and safeguards", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const client = await connectClient(setup)
        try {
            const instructions = client.getInstructions() ?? ""
            // The first guidance an MCP client sees is discovering and using the authorized API
            const opening = instructions.split("\n\n")[0] ?? ""
            expect(opening).toContain("list_routes")
            expect(opening).toContain("call_api")
            expect(instructions.indexOf("list_routes")).toBeLessThan(
                instructions.indexOf("tracking_exclude=1")
            )

            // No conflicting instruction telling the MCP agent to open a browser
            expect(instructions).not.toContain("Open one first")
            expect(instructions).not.toContain("Open it first")
            expect(instructions).toContain(
                "Use authorized API operations through MCP only. Never switch to a browser, public form, or session credentials for app operations, and never delegate that workaround."
            )

            // Preserves tracking_exclude=1 rules for human testers
            expect(instructions).toContain("tracking_exclude=1")
            expect(instructions).toContain("before any # fragment")
            expect(instructions).toContain(
                "When the tester opens it first in their browser and waits for the parameter to disappear, it excludes that browser from visitor reports and ad conversions without granting access."
            )
            expect(instructions).toContain(
                "Never use tracking_exclude=1 in ads, customer emails, or prospect links."
            )

            expect(instructions).toContain("GET /api/auth/session")
            expect(instructions).toContain(
                "effective per-area permissions, and granted scopes"
            )
            expect(instructions).toContain("POST dry runs")
            expect(instructions).toContain("403 browser-only")
            expect(instructions).toContain("Keep real approvals")
            expect(instructions).toContain("reusable API and MCP fix")
            expect(instructions).toContain("keep the original request open")
            expect(instructions).toContain("never bypass restrictions")
            expect(instructions).toContain("never retry a pending request")
            expect(instructions).toContain("needs-approval")
            expect(instructions).toContain("always give the person that link")
            expect(instructions).toContain(
                "A listed route alone never grants authority"
            )
            expect(instructions).toContain(
                "authority actually granted for the task"
            )
            expect(instructions).toContain(
                "Do not add another prompt for an already authorized action permitted directly by the app"
            )
            expect(instructions).toContain(
                "sends, deletions, reaching customers, or other consequential"
            )
            expect(instructions).toContain(
                "ask only for that, then follow the same request"
            )
            expect(instructions).not.toContain(
                "Ask the person before anything that changes their data"
            )
            expect(instructions).not.toContain("Every route answers JSON")

            const { tools } = await client.listTools()
            const list_routes = tools.find(
                (tool) => tool.name === "list_routes"
            )
            const call_api = tools.find((tool) => tool.name === "call_api")

            expect(list_routes?.description).toContain(
                "caller's role, token scopes, and browser-only limits"
            )
            expect(list_routes?.description).toContain(
                "omit `path` or broaden it"
            )

            expect(call_api?.description).toBe(
                "Calls an authorized route as the person who allowed you in and returns its result. GET requests work with read access; non-GET requests (including POST dry runs) require act scope and the route's permissions."
            )
        } finally {
            await client.close()
        }
    })
})

describe("list_routes discovery and no-match behavior", () => {
    test("preserves existing allowed match format and runs an authorized dry run", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const client = await connectClient(setup)
        try {
            const all_routes = toolText(
                await client.callTool({ name: "list_routes" })
            )
            expect(all_routes).toContain("GET /api/users (team: read)")
            expect(all_routes).toContain(
                "GET /api/auth/session\n  Who's logged in, their effective permissions in each area, and the granted connection or token scopes."
            )
            expect(all_routes).toContain("POST /api/jobs/:name (jobs: write)")
            expect(all_routes).toContain(
                "PATCH /api/files/:file_id (files: write)\n  Renames a file, or moves it into a folder, or both.\n  body: { name?: string, folder_id?: uuid | null }"
            )
            expect(all_routes).toContain(
                "One listed as people_only requires a person in a browser session (403 browser-only) and stays a human decision."
            )
            expect(all_routes).toContain(
                "Some runs require a browser session rather than a token or MCP connection (403 browser-only)."
            )
            expect(all_routes).not.toContain("/api/account/sessions")
            expect(all_routes).not.toContain("/api/jobs/requests/:id/approve")
            expect(all_routes).not.toContain("/api/auth/start")

            const users_routes = toolText(
                await client.callTool({
                    name: "list_routes",
                    arguments: { path: "/api/users" }
                })
            )
            expect(users_routes).toContain("GET /api/users (team: read)")
            expect(users_routes).toContain(
                "POST /api/users/:slug/login-links (team: write)"
            )
            expect(users_routes).not.toContain("/api/files")

            // GET /api/auth/session exposes both effective per-area permissions and granted scopes
            const session = await client.callTool({
                name: "call_api",
                arguments: { method: "GET", path: "/api/auth/session" }
            })
            expect(session.isError).toBe(false)
            const session_data = callApiAnswer(session)
            expect(session_data.status).toBe(200)
            expect(session_answer.parse(session_data.body)).toMatchObject({
                user: { email: ADA },
                permissions: { jobs: "write", team: "write" },
                scopes: ["read", "act"]
            })

            const dry_run = await client.callTool({
                name: "call_api",
                arguments: {
                    method: "POST",
                    path: "/api/jobs/prune-sessions",
                    body: { input: {} }
                }
            })
            expect(dry_run.isError).toBe(false)
            const parsed = callApiAnswer(dry_run)
            expect(parsed.status).toBe(200)
            expect(dry_run_answer.parse(parsed.body)).toMatchObject({
                dry_run: true
            })
            expect(setup.started).toEqual([])
        } finally {
            await client.close()
        }
    })

    test("returns actionable guidance on no matches and is identical across missing, unpermitted, browser-only, and public paths", async () => {
        const setup = await testApi({
            access: {
                team: [],
                roles: { ...ACCESS.roles, member: { workflows: "read" } }
            }
        })
        await logInAs(setup, ADA, "member")
        const client = await connectClient(setup)
        try {
            const missing = await client.callTool({
                name: "list_routes",
                arguments: { path: "/api/does-not-exist" }
            })
            const unpermitted = await client.callTool({
                name: "list_routes",
                arguments: { path: "/api/users" }
            })
            const browser_only = await client.callTool({
                name: "list_routes",
                arguments: { path: "/api/account/sessions" }
            })
            const unauthenticated = await client.callTool({
                name: "list_routes",
                arguments: { path: "/api/auth/start" }
            })

            const reply = toolText(missing)
            expect(missing.isError).not.toBe(true)
            expect(reply).toContain("caller's role, token scopes")
            expect(reply).toContain("no matching route may exist")
            expect(reply).toContain("broader list_routes call")
            expect(reply).toContain("GET /api/auth/session")
            expect(reply).toContain("reusable API and MCP fix")
            expect(reply).not.toContain("/api/users")
            expect(reply).not.toContain("/api/account/sessions")

            // Indistinguishable replies ensure hidden routes are never leaked
            expect(toolText(unpermitted)).toBe(reply)
            expect(toolText(browser_only)).toBe(reply)
            expect(toolText(unauthenticated)).toBe(reply)

            // Broader discovery and session inspection show what is actually allowed
            const broader = toolText(
                await client.callTool({ name: "list_routes" })
            )
            expect(broader).toContain(
                "GET /api/workflows/runs (workflows: read)"
            )
            expect(broader).toContain("GET /api/auth/session")
            expect(broader).not.toContain("/api/users")
            expect(broader).not.toContain("/api/workflows/runs/:id/retry")
            expect(broader).not.toContain("/api/account/sessions")

            const session = await client.callTool({
                name: "call_api",
                arguments: { method: "GET", path: "/api/auth/session" }
            })
            expect(session.isError).toBe(false)
            const session_data = callApiAnswer(session)
            expect(session_data.status).toBe(200)
            expect(session_answer.parse(session_data.body)).toMatchObject({
                user: { email: ADA },
                permissions: { workflows: "read", team: "none" },
                scopes: ["read", "act"]
            })

            // Calling an unpermitted route directly stays blocked with 403 not-permitted
            const refused = await client.callTool({
                name: "call_api",
                arguments: { method: "GET", path: "/api/users" }
            })
            expect(refused.isError).toBe(true)
            const refused_data = callApiAnswer(refused)
            expect(refused_data.status).toBe(403)
            expect(api_failure.parse(refused_data.body).error).toMatchObject({
                reason: "not-permitted",
                area: "team",
                level: "read"
            })
        } finally {
            await client.close()
        }
    })

    test("hides write routes for a read-only token and blocks POST dry runs with 403 read-only", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const client = await connectClient(setup, { scopes: ["read"] })
        try {
            const jobs = toolText(
                await client.callTool({
                    name: "list_routes",
                    arguments: { path: "/api/jobs" }
                })
            )
            expect(jobs).toContain("GET /api/jobs (jobs: read)")
            expect(jobs).toContain("GET /api/jobs/requests (jobs: read)")
            expect(jobs).not.toContain("POST /api/jobs/:name")

            const hidden_write = toolText(
                await client.callTool({
                    name: "list_routes",
                    arguments: { path: "/api/jobs/:name" }
                })
            )
            const unknown_path = toolText(
                await client.callTool({
                    name: "list_routes",
                    arguments: { path: "/api/does-not-exist" }
                })
            )
            expect(hidden_write).toBe(unknown_path)

            // Read-only scope narrows effective permissions to read and reports scopes: ["read"]
            const session = await client.callTool({
                name: "call_api",
                arguments: { method: "GET", path: "/api/auth/session" }
            })
            expect(session.isError).toBe(false)
            const session_data = callApiAnswer(session)
            expect(session_data.status).toBe(200)
            expect(session_answer.parse(session_data.body)).toMatchObject({
                user: { email: ADA },
                permissions: { jobs: "read", team: "read" },
                scopes: ["read"]
            })

            const dry_run = await client.callTool({
                name: "call_api",
                arguments: {
                    method: "POST",
                    path: "/api/jobs/prune-sessions",
                    body: { input: {} }
                }
            })
            expect(dry_run.isError).toBe(true)
            const parsed = callApiAnswer(dry_run)
            expect(parsed.status).toBe(403)
            const failure = api_failure.parse(parsed.body).error
            expect(failure.reason).toBe("read-only")
            expect(failure.message).toContain("POST dry runs")
            expect(failure.message).toContain("act scope")
            expect(setup.started).toEqual([])
        } finally {
            await client.close()
        }
    })
})

describe("protected browser-only actions", () => {
    test("keeps 403 browser-only safeguards intact with aligned guidance on inBrowser and people_only routes", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const client = await connectClient(setup)
        try {
            const sessions = await client.callTool({
                name: "call_api",
                arguments: { method: "GET", path: "/api/account/sessions" }
            })
            expect(sessions.isError).toBe(true)
            const sessions_data = callApiAnswer(sessions)
            expect(sessions_data.status).toBe(403)
            const sessions_error = api_failure.parse(sessions_data.body).error
            expect(sessions_error.reason).toBe("browser-only")
            expect(sessions_error.message).toContain("browser session")
            expect(sessions_error.message).toContain(
                "personal security or approval decisions"
            )
            expect(sessions_error.message).toContain("API and MCP fix")

            const approve = await client.callTool({
                name: "call_api",
                arguments: {
                    method: "POST",
                    path: `/api/jobs/requests/${crypto.randomUUID()}/approve`,
                    body: {
                        seen: {
                            plan: { summary: "None", changes: 0 },
                            outside: { reaches_people: false, cost: 0 }
                        }
                    }
                }
            })
            expect(approve.isError).toBe(true)
            const approve_data = callApiAnswer(approve)
            expect(approve_data.status).toBe(403)
            expect(api_failure.parse(approve_data.body).error.reason).toBe(
                "browser-only"
            )

            const people_only = await client.callTool({
                name: "call_api",
                arguments: {
                    method: "PUT",
                    path: "/api/settings/job_approval_limit",
                    body: { value: 25, note: "Test attempt" }
                }
            })
            expect(people_only.isError).toBe(true)
            const setting_data = callApiAnswer(people_only)
            expect(setting_data.status).toBe(403)
            expect(api_failure.parse(setting_data.body).error).toMatchObject({
                reason: "browser-only",
                message: sessions_error.message
            })
        } finally {
            await client.close()
        }
    })

    test("keeps 403 browser-only safeguard intact on only_people_retry workflow runs", async () => {
        const guarded = defineWorkflow({
            name: "test-mcp-only-people-retry",
            input: z.object({ channel: z.enum(["text", "log"]) }),
            only_people_retry: ({ channel }) => channel === "text",
            run: async () => null
        })
        WORKFLOWS.push(guarded)
        try {
            const setup = await testApi()
            await logInAs(setup, ADA)
            const addFailed = (
                id: string,
                input: { channel: "text" | "log" }
            ) =>
                setup.runs.set(id, {
                    id,
                    workflow: guarded.name,
                    title: id,
                    status: "failed",
                    input: JSON.stringify(input),
                    error: "Simulated failure",
                    created_at: new Date().toISOString(),
                    completed_at: new Date().toISOString(),
                    output: null,
                    steps: []
                })
            addFailed("run-text", { channel: "text" })
            addFailed("run-log", { channel: "log" })

            const client = await connectClient(setup)
            try {
                const refused = await client.callTool({
                    name: "call_api",
                    arguments: {
                        method: "POST",
                        path: "/api/workflows/runs/run-text/retry"
                    }
                })
                expect(refused.isError).toBe(true)
                const refused_data = callApiAnswer(refused)
                expect(refused_data.status).toBe(403)
                const error = api_failure.parse(refused_data.body).error
                expect(error.reason).toBe("browser-only")
                expect(error.message).toContain("browser session")
                expect(error.message).toContain("personal retry decisions")
                expect(error.message).toContain("API and MCP fix")
                expect(setup.retried).toEqual([])

                const allowed = await client.callTool({
                    name: "call_api",
                    arguments: {
                        method: "POST",
                        path: "/api/workflows/runs/run-log/retry"
                    }
                })
                expect(allowed.isError).toBe(false)
                expect(callApiAnswer(allowed).status).toBe(200)
                expect(setup.retried).toEqual(["run-log"])
            } finally {
                await client.close()
            }
        } finally {
            WORKFLOWS.pop()
        }
    })
})
