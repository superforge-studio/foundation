import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { eq } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { oauthWith } from "@/backend/agents/oauth"
import { ACCESS } from "@/backend/auth/app"
import { LARGEST_MCP_FILE } from "@/backend/files/send"
import {
    type Infra,
    infraClient,
    standInAgentToken,
    standInInfra
} from "@/backend/infra"
import { mcpWith } from "@/backend/mcp"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { users } from "@/database/schema"
import { Storage } from "@/database/storage"
import { memoryStore } from "@/database/tests/support/storage"
import type { AgentAllowed, AgentScope } from "@/utilities/schemas/agents"

// Claude in the app: its token in a cookie's place, what it may and may not
// do, the Allow page's routes and the Connected list, where it logs in,
// and the MCP, all on Infra's stand-in, which checks the tokens a test
// mints as Infra signs them

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
    vi.restoreAllMocks()
})

const ADA = "ada@example.com"

// The address Claude's tokens are for: the app's MCP
const RESOURCE = "http://localhost/admin/mcp"

// What Infra answers about a request, and is told as it's allowed
type AgentRequested = Awaited<ReturnType<Infra["agentRequest"]>>
type AgentAllow = Parameters<Infra["allowAgent"]>[1]

type Setup = Awaited<ReturnType<typeof testApi>>

// The ID of the team member at `email`, as a token names them, or one no
// one has when nobody on the team is
async function userIdOf(setup: Setup, email: string) {
    const [user] = await setup.database
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
    return user?.id ?? crypto.randomUUID()
}

// A request to the API as Claude, with a token for the team member at
// `email`, or for `user_id`
async function asClaude(
    setup: Setup,
    path: string,
    options: {
        email?: string
        user_id?: string
        scopes?: AgentScope[]
        origin?: string
        method?: string
        body?: unknown
    } = {}
) {
    const token = await standInAgentToken({
        user_id:
            options.user_id ?? (await userIdOf(setup, options.email ?? ADA)),
        resource: `${options.origin ?? "http://localhost"}/admin/mcp`,
        scopes: options.scopes,
        origin: options.origin
    })
    return await setup.api.request(`http://localhost${path}`, {
        method: options.method ?? "GET",
        headers: {
            Authorization: `Bearer ${token}`,
            ...(options.body === undefined
                ? {}
                : { "Content-Type": "application/json" })
        },
        body:
            options.body === undefined
                ? undefined
                : JSON.stringify(options.body)
    })
}

// What the API says a request is logged in as
async function loggedInAs(response: Response) {
    const { user }: { user: { email: string } | null } = await response.json()
    return user?.email ?? null
}

describe("Claude's token", () => {
    test("logs in as the person on the team who allowed it", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        expect(
            await loggedInAs(await asClaude(setup, "/api/auth/session"))
        ).toBe(ADA)
        expect((await asClaude(setup, "/api/users")).status).toBe(200)
    })

    test("is refused for someone not on the team", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const session = await asClaude(setup, "/api/auth/session", {
            email: "bob@example.com"
        })
        expect(await loggedInAs(session)).toBeNull()
        const users = await asClaude(setup, "/api/users", {
            email: "bob@example.com"
        })
        expect(users.status).toBe(401)
    })

    test("is refused for a token that names an email, not an ID", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        expect(
            (await asClaude(setup, "/api/users", { user_id: ADA })).status
        ).toBe(401)
    })

    test("is refused for another MCP's address on the same app", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const token = await standInAgentToken({
            user_id: await userIdOf(setup, ADA),
            resource: "http://localhost/mcp"
        })
        const response = await setup.api.request("http://localhost/api/users", {
            headers: { Authorization: `Bearer ${token}` }
        })
        expect(response.status).toBe(401)
    })

    test("stops working the moment its person leaves the team", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        expect((await asClaude(setup, "/api/users")).status).toBe(200)
        setup.team.length = 0
        expect((await asClaude(setup, "/api/users")).status).toBe(401)
    })

    test("stops working the moment its person is listed with another address", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const [ada] = setup.team
        if (ada === undefined) {
            throw new Error("Ada isn't listed")
        }
        setup.team[0] = { ...ada, email: "ada@lovelace.dev" }
        expect((await asClaude(setup, "/api/users")).status).toBe(401)
    })

    test("is refused on any app but the one it was made for", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const elsewhere = await asClaude(setup, "/api/users", {
            origin: "https://someone-else.example"
        })
        expect(elsewhere.status).toBe(401)
    })

    test("is refused once it has run out", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const token = await standInAgentToken({
            user_id: await userIdOf(setup, ADA),
            resource: RESOURCE,
            // Past the few seconds of leeway a clock is given
            expires_in: "1 minute ago"
        })
        const response = await setup.api.request("http://localhost/api/users", {
            headers: { Authorization: `Bearer ${token}` }
        })
        expect(response.status).toBe(401)
    })

    test("allowed to read, it reads and changes nothing", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const read = { scopes: ["read"] satisfies AgentScope[] }
        expect((await asClaude(setup, "/api/users", read)).status).toBe(200)
        const change = await asClaude(setup, "/api/jobs/prune-sessions", {
            ...read,
            method: "POST",
            body: {}
        })
        expect(change.status).toBe(403)
        expect((await change.json()).error.reason).toBe("read-only")
    })

    test("is refused when it names no scope the app knows", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const none = await asClaude(setup, "/api/users", { scopes: [] })
        expect(none.status).toBe(401)
    })

    test("is refused, with no call to Infra, when it isn't a JWT at all", async () => {
        const checked: string[] = []
        const infra: Infra = {
            ...standInInfra(),
            checkAgentToken: async (token) => {
                checked.push(token)
                return {
                    ok: false,
                    error: { reason: "invalid-token", message: "No" }
                }
            }
        }
        const setup = await testApi({ infra })
        const response = await setup.api.request("http://localhost/api/users", {
            headers: { Authorization: "Bearer junk" }
        })
        expect(response.status).toBe(401)
        expect(checked).toEqual([])
    })

    test("is answered 503, not 401, when Infra's keys can't be fetched to check it", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        const infra: Infra = {
            ...standInInfra(),
            checkAgentToken: async () => ({
                ok: false,
                error: { reason: "unavailable", message: "Infra is down" }
            })
        }
        const setup = await testApi({ infra })
        const token = "aaa.bbb.ccc"
        for (const path of ["/api/users", "/api/auth/session"]) {
            const response = await setup.api.request(
                `http://localhost${path}`,
                {
                    headers: { Authorization: `Bearer ${token}` }
                }
            )
            expect(response.status).toBe(503)
            expect((await response.json()).error.reason).toBe("unavailable")
        }
        const mcp = mcpWith(setup.api)
        const answered = await mcp.request("http://localhost/admin/mcp", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                "content-type": "application/json",
                accept: "application/json, text/event-stream"
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
        })
        expect(answered.status).toBe(503)
        expect(answered.headers.get("www-authenticate")).toBeNull()
    })

    test("can't touch who logs in, or where", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const sessions = await asClaude(setup, "/api/account/sessions")
        expect(sessions.status).toBe(403)
        expect((await sessions.json()).error.reason).toBe("browser-only")
        const connections = await asClaude(setup, "/api/account/connections")
        expect(connections.status).toBe(403)
    })
})

describe("the Allow page and the Connected list", () => {
    // The stand-in, recording what the app tells Infra
    // about each: Claude's requests and connection, or `asking`'s in its place
    function recordingInfra(
        asking: Partial<Extract<AgentRequested, { ok: true }>["data"]> = {}
    ) {
        const allowed: ({ request_id: string } & AgentAllow)[] = []
        const denied: string[] = []
        const ended: string[] = []
        const infra: Infra = {
            ...standInInfra(),
            agentRequest: async (request_id) => ({
                ok: true,
                data: {
                    id: request_id,
                    client_name: "Claude",
                    client_checked: true,
                    client_host: "claude.ai",
                    scopes: ["read", "act"],
                    resource:
                        request_id === ANOTHER_MCPS
                            ? "http://localhost/mcp"
                            : RESOURCE,
                    expires_at: new Date(Date.now() + 60_000),
                    ...asking
                }
            }),
            denyAgent: async (request_id) => {
                denied.push(request_id)
                return {
                    ok: true,
                    data: { redirect_to: "https://claude.ai/callback?error=x" }
                }
            },
            allowAgent: async (request_id, told) => {
                allowed.push({ request_id, ...told })
                return {
                    ok: true,
                    data: { redirect_to: "https://claude.ai/callback?code=x" }
                }
            },
            agentConnections: async (user_id) => ({
                ok: true,
                data: [
                    {
                        id: "6b9c0a52-7d1b-4c43-9a4b-2f7e3d1c5a01",
                        user_id,
                        client_name: asking.client_name ?? "Claude",
                        client_checked: asking.client_checked ?? true,
                        client_host: asking.client_host ?? "claude.ai",
                        scopes: ["read", "act"],
                        resource: RESOURCE,
                        last_used_at: new Date(),
                        created_at: new Date()
                    }
                ]
            }),
            endAgentConnection: async (connection_id) => {
                ended.push(connection_id)
                return { ok: true, data: null }
            }
        }
        return { infra, allowed, denied, ended }
    }
    const REQUEST = "0f3b2c1d-9e8a-4b7c-8d6e-5f4a3b2c1d0e"
    // A request for another MCP on the same origin, as a copy's customers'
    const ANOTHER_MCPS = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"

    test("a request for another address than the team's MCP isn't the team's to allow", async () => {
        const { infra, allowed } = recordingInfra()
        const setup = await testApi({ infra })
        const ada = await logInAs(setup, ADA)
        const headers = { headers: { Cookie: ada.cookie } }
        const shown = await setup.client.api.connect[":request_id"].$get(
            { param: { request_id: ANOTHER_MCPS } },
            headers
        )
        expect(shown.status).toBe(404)
        const allow = await setup.client.api.connect[":request_id"].allow.$post(
            { param: { request_id: ANOTHER_MCPS }, json: { scopes: ["read"] } },
            headers
        )
        expect(allow.status).toBe(404)
        expect(allowed).toEqual([])
    })

    test("someone on the team allows it, as themselves", async () => {
        const { infra, allowed } = recordingInfra()
        const setup = await testApi({ infra })
        const ada = await logInAs(setup, ADA)
        const response = await setup.client.api.connect[
            ":request_id"
        ].allow.$post(
            { param: { request_id: REQUEST }, json: { scopes: ["read"] } },
            { headers: { Cookie: ada.cookie } }
        )
        expect(response.status).toBe(200)
        expect(allowed).toEqual([
            { request_id: REQUEST, user_id: ada.id, scopes: ["read"] }
        ])
    })

    // An app Infra hasn't checked, by a name it made up
    const STRANGER = {
        client_name: "Meeting Notes",
        client_checked: false,
        client_host: "notes.example.net"
    }

    // Ada, answering a request of `asking`'s, allowing it with `json`
    async function adaAsked(asking: Parameters<typeof recordingInfra>[0]) {
        const recorded = recordingInfra(asking)
        const setup = await testApi({ infra: recorded.infra })
        const ada = await logInAs(setup, ADA)
        const headers = { headers: { Cookie: ada.cookie } }
        const param = { request_id: REQUEST }
        const { ":request_id": request } = setup.client.api.connect
        return {
            ...recorded,
            ada,
            setup,
            headers,
            shown: () => request.$get({ param }, headers),
            allow: (json: AgentAllowed) =>
                request.allow.$post({ param, json }, headers),
            deny: () => request.deny.$post({ param }, headers)
        }
    }

    test("the page is told whether Infra has checked an app, and where its access goes", async () => {
        const { shown } = await adaAsked(STRANGER)
        expect(await (await shown()).json()).toMatchObject({
            request: STRANGER
        })
    })

    test("Claude, checked, is let act with no second choice", async () => {
        const { ada, allow, allowed } = await adaAsked({})
        expect((await allow({ scopes: ["read", "act"] })).status).toBe(200)
        expect(allowed).toEqual([
            {
                request_id: REQUEST,
                user_id: ada.id,
                scopes: ["read", "act"]
            }
        ])
    })

    test("an unchecked app is let read, with nothing said of acting", async () => {
        const { ada, allow, allowed } = await adaAsked(STRANGER)
        expect((await allow({ scopes: ["read"] })).status).toBe(200)
        expect(allowed).toEqual([
            { request_id: REQUEST, user_id: ada.id, scopes: ["read"] }
        ])
    })

    test.each<AgentAllowed>([
        { scopes: ["read", "act"] },
        { scopes: ["act"] },
        { scopes: ["read", "act"], act_confirmed: false }
    ])(
        "an unchecked app is never let act without the choice of its own: %o",
        async (json) => {
            const { allow, allowed } = await adaAsked(STRANGER)
            const refused = await allow(json)
            expect(refused.status).toBe(400)
            expect(await refused.json()).toMatchObject({
                error: { reason: "act-not-confirmed" }
            })
            expect(allowed).toEqual([])
        }
    )

    test("an unchecked app called Claude, on this computer, needs the choice too: the name decides nothing", async () => {
        const { allow, allowed } = await adaAsked({
            client_name: "Claude Code",
            client_checked: false,
            client_host: "localhost:53111"
        })
        expect((await allow({ scopes: ["read", "act"] })).status).toBe(400)
        expect(allowed).toEqual([])
    })

    test("an unchecked app is let act once they chose it, and Infra is told so", async () => {
        const { ada, allow, allowed } = await adaAsked(STRANGER)
        const response = await allow({
            scopes: ["read", "act"],
            act_confirmed: true
        })
        expect(response.status).toBe(200)
        expect(allowed).toEqual([
            {
                request_id: REQUEST,
                user_id: ada.id,
                scopes: ["read", "act"],
                act_confirmed: true
            }
        ])
    })

    test("a choice that isn't a plain true or false is refused", async () => {
        const { setup, ada, allowed } = await adaAsked(STRANGER)
        const response = await setup.api.request(
            `http://localhost/api/connect/${REQUEST}/allow`,
            {
                method: "POST",
                headers: {
                    Cookie: ada.cookie,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    scopes: ["read", "act"],
                    act_confirmed: "true"
                })
            }
        )
        expect(response.status).toBe(400)
        expect(allowed).toEqual([])
    })

    test("Infra saying the choice wasn't made reaches the page as that", async () => {
        const { infra } = recordingInfra()
        const setup = await testApi({
            infra: {
                ...infra,
                // Checked as it was asked, and not as it was allowed
                allowAgent: async () => ({
                    ok: false,
                    error: { reason: "act-not-confirmed", message: "No" }
                })
            }
        })
        const { cookie } = await logInAs(setup, ADA)
        const refused = await setup.client.api.connect[
            ":request_id"
        ].allow.$post(
            { param: { request_id: REQUEST }, json: { scopes: ["act"] } },
            { headers: { Cookie: cookie } }
        )
        expect(refused.status).toBe(400)
        expect(await refused.json()).toMatchObject({
            error: { reason: "act-not-confirmed" }
        })
    })

    test("declining goes back to a checked app, and never to an unchecked one's site", async () => {
        const claude = await adaAsked({})
        expect(await (await claude.deny()).json()).toEqual({
            redirect_to: "https://claude.ai/callback?error=x"
        })
        const stranger = await adaAsked(STRANGER)
        const response = await stranger.deny()
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ redirect_to: null })
        // Infra is told all the same, so the request is over
        expect(stranger.denied).toEqual([REQUEST])
    })

    test("the Connected list says which apps aren't checked, and where their access goes", async () => {
        const { setup, headers } = await adaAsked(STRANGER)
        const listed = await setup.client.api.account.connections.$get(
            {},
            headers
        )
        expect(await listed.json()).toMatchObject({
            connections: [STRANGER]
        })
    })

    test("nobody logged out, and no token, may allow it", async () => {
        const { infra, allowed } = recordingInfra()
        const setup = await testApi({ infra })
        const outsider = await setup.client.api.connect[
            ":request_id"
        ].allow.$post({
            param: { request_id: REQUEST },
            json: { scopes: ["read"] }
        })
        expect(outsider.status).toBe(401)
        await logInAs(setup, ADA)
        const token = await asClaude(setup, `/api/connect/${REQUEST}/allow`, {
            method: "POST",
            body: { scopes: ["read"] }
        })
        expect(token.status).toBe(403)
        expect(allowed).toEqual([])
    })

    test("someone disconnects only their own", async () => {
        const { infra, ended } = recordingInfra()
        const setup = await testApi({ infra })
        const { cookie } = await logInAs(setup, ADA)
        const end = (connection_id: string) =>
            setup.client.api.account.connections[":connection_id"].$delete(
                { param: { connection_id } },
                { headers: { Cookie: cookie } }
            )
        expect((await end("1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d")).status).toBe(
            404
        )
        expect((await end("6b9c0a52-7d1b-4c43-9a4b-2f7e3d1c5a01")).status).toBe(
            200
        )
        expect(ended).toEqual(["6b9c0a52-7d1b-4c43-9a4b-2f7e3d1c5a01"])
    })
})

describe("where Claude logs in", () => {
    test("the MCP's metadata names the app itself", async () => {
        const oauth = oauthWith(() => standInInfra())
        const local = await oauth.request(
            "http://localhost:3000/.well-known/oauth-protected-resource"
        )
        expect(await local.json()).toMatchObject({
            resource: "http://localhost:3000/admin/mcp",
            authorization_servers: ["http://localhost:3000"]
        })
        const live = await oauth.request(
            "http://example.com/.well-known/oauth-protected-resource/admin/mcp"
        )
        expect((await live.json()).resource).toBe(
            "https://example.com/admin/mcp"
        )
    })

    test("the server's metadata names the app's own addresses, with no call to Infra", async () => {
        const sent: Request[] = []
        const infra = infraClient({
            key: `sf_secret_${"a".repeat(32)}`,
            url: "https://infra.example/v1",
            send: async (input, init) => {
                sent.push(new Request(input, init))
                return Response.json({})
            }
        })
        const oauth = oauthWith(() => infra)
        const response = await oauth.request(
            "http://example.com/.well-known/oauth-authorization-server"
        )
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({
            issuer: "https://example.com",
            authorization_endpoint: "https://example.com/oauth/authorize",
            token_endpoint: "https://example.com/oauth/token",
            scopes_supported: ["read", "act"]
        })
        expect(sent).toEqual([])
    })

    test("Claude's OAuth calls go to Infra with the app's key and origin, and authorize ends on the Allow page", async () => {
        const sent: Request[] = []
        const request_id = "3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90"
        const infra = infraClient({
            key: `sf_secret_${"a".repeat(32)}`,
            url: "https://infra.example/v1",
            send: async (input, init) => {
                sent.push(new Request(input, init))
                return Response.json({ request: { id: request_id } })
            }
        })
        const oauth = oauthWith(() => infra)
        const response = await oauth.request(
            "http://example.com/oauth/authorize?client_id=c&state=s"
        )
        expect(response.status).toBe(302)
        expect(response.headers.get("location")).toBe(
            `https://example.com/connect/${request_id}`
        )
        const [call] = sent
        expect(call?.url).toBe(
            "https://infra.example/v1/agents/oauth/authorize?client_id=c&state=s"
        )
        expect(call?.headers.get("authorization")).toBe(
            `Bearer sf_secret_${"a".repeat(32)}`
        )
        expect(call?.headers.get("app-origin")).toBe("https://example.com")

        const unknown = await oauth.request("http://example.com/oauth/other")
        expect(unknown.status).toBe(404)
        expect((await unknown.json()).error.reason).toBe("not-found")
    })

    test("an OAuth call's body is a few kilobytes at most, never sent on", async () => {
        const sent: Request[] = []
        const infra = infraClient({
            key: `sf_secret_${"a".repeat(32)}`,
            url: "https://infra.example/v1",
            send: async (input, init) => {
                sent.push(new Request(input, init))
                return Response.json({})
            }
        })
        const oauth = oauthWith(() => infra)
        const response = await oauth.request("http://example.com/oauth/token", {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: "a".repeat(64 * 1024)
        })
        expect(response.status).toBe(413)
        expect((await response.json()).error.reason).toBe("too-large")
        expect(sent).toEqual([])
    })
})

describe("the MCP", () => {
    test("without a token, it says where to log in", async () => {
        const setup = await testApi()
        const mcp = mcpWith(setup.api)
        const response = await mcp.request("http://localhost/admin/mcp", {
            method: "POST",
            headers: {
                "content-type": "application/json",
                accept: "application/json, text/event-stream"
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
        })
        expect(response.status).toBe(401)
        expect(response.headers.get("www-authenticate")).toBe(
            'Bearer resource_metadata="http://localhost/.well-known/oauth-protected-resource/admin/mcp"'
        )
        expect((await response.json()).error.reason).toBe("logged-out")
    })

    test("answers under /admin, leaving /mcp for a customer MCP", async () => {
        const setup = await testApi()
        const mcp = mcpWith(setup.api)
        const left = await mcp.request("http://localhost/mcp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
        })
        expect(left.status).toBe(404)
    })

    test("lists the API's routes, and calls one as the person", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const token = await standInAgentToken({
            user_id: await userIdOf(setup, ADA),
            resource: RESOURCE
        })
        const mcp = mcpWith(setup.api)
        const client = new Client({ name: "test", version: "1.0.0" })
        await client.connect(
            new StreamableHTTPClientTransport(
                new URL("http://localhost/admin/mcp"),
                {
                    fetch: async (url, init) => await mcp.request(url, init),
                    requestInit: {
                        headers: { Authorization: `Bearer ${token}` }
                    }
                }
            )
        )
        const text = (result: Awaited<ReturnType<Client["callTool"]>>) =>
            (Array.isArray(result.content) ? result.content : [])
                .map((part: { text?: string }) => part.text ?? "")
                .join("\n")

        const routes = text(await client.callTool({ name: "list_routes" }))
        expect(routes).toContain("GET /api/users (team: read)")
        expect(routes).toContain("POST /api/jobs/:name (jobs: write)")
        expect(routes).toContain("GET /api/auth/session")
        // Each with what it does, and the body and query it takes
        expect(routes).toContain(
            "PATCH /api/files/:file_id (files: write)\n  Renames a file, or moves it into a folder, or both.\n  body: { name?: string, folder_id?: uuid | null }"
        )
        expect(routes).toContain(
            "GET /api/workflows/runs/:id/steps (workflows: read)\n  A page of a run's steps, for the ones the run's own answer leaves out.\n  query: { before?: number, limit?: number }"
        )
        // Narrowed to the routes under a path
        const files = text(
            await client.callTool({
                name: "list_routes",
                arguments: { path: "/api/files" }
            })
        )
        expect(files).toContain("POST /api/files/folders (files: write)")
        expect(files).not.toContain("/api/users")
        // What only a browser may call, or anyone may, isn't offered
        expect(routes).not.toContain("GET /api/account/sessions")
        expect(routes).not.toContain("POST /api/auth/start")
        expect(routes).not.toContain("/api/webhooks")

        const users = await client.callTool({
            name: "call_api",
            arguments: { method: "GET", path: "/api/users" }
        })
        expect(users.isError).toBe(false)
        expect(text(users)).toMatch(/^200/)
        expect(text(users)).toContain(ADA)
        await client.close()
    })

    test("lists only the routes the person's role reaches", async () => {
        const setup = await testApi({
            access: {
                team: [],
                roles: { ...ACCESS.roles, member: { workflows: "read" } }
            }
        })
        await logInAs(setup, ADA, "member")
        const token = await standInAgentToken({
            user_id: await userIdOf(setup, ADA),
            resource: RESOURCE
        })
        const mcp = mcpWith(setup.api)
        const client = new Client({ name: "test", version: "1.0.0" })
        await client.connect(
            new StreamableHTTPClientTransport(
                new URL("http://localhost/admin/mcp"),
                {
                    fetch: async (url, init) => await mcp.request(url, init),
                    requestInit: {
                        headers: { Authorization: `Bearer ${token}` }
                    }
                }
            )
        )
        const listed = await client.callTool({ name: "list_routes" })
        const routes = (Array.isArray(listed.content) ? listed.content : [])
            .map((part: { text?: string }) => part.text ?? "")
            .join("\n")
        expect(routes).toContain("GET /api/workflows/runs (workflows: read)")
        expect(routes).not.toContain("/api/users")
        expect(routes).not.toContain("/api/workflows/runs/:id/retry")
        await client.close()
    })

    test("a connection that may only read makes GET requests alone", async () => {
        const setup = await testApi()
        await logInAs(setup, ADA)
        const token = await standInAgentToken({
            user_id: await userIdOf(setup, ADA),
            resource: RESOURCE,
            scopes: ["read"]
        })
        const mcp = mcpWith(setup.api)
        const client = new Client({ name: "test", version: "1.0.0" })
        await client.connect(
            new StreamableHTTPClientTransport(
                new URL("http://localhost/admin/mcp"),
                {
                    fetch: async (url, init) => await mcp.request(url, init),
                    requestInit: {
                        headers: { Authorization: `Bearer ${token}` }
                    }
                }
            )
        )
        const started = await client.callTool({
            name: "call_api",
            arguments: {
                method: "POST",
                path: "/api/auth/start",
                body: { email: ADA }
            }
        })
        expect(started.isError).toBe(true)
        const said = (Array.isArray(started.content) ? started.content : [])
            .map((part: { text?: string }) => part.text ?? "")
            .join("\n")
        expect(said).toMatch(/^403/)
        await client.close()
    })

    test("reads supported files directly over MCP without presigning, refuses unsupported or oversized files, and enforces permissions", async () => {
        const memory = memoryStore({ presigns: true })
        const presign_get = vi.spyOn(memory.store, "presignGet")
        const setup = await testApi({
            storage: new Storage(memory.store),
            access: {
                team: [],
                roles: {
                    ...ACCESS.roles,
                    member: { files: "none" }
                }
            }
        })
        const owner = await logInAs(setup, ADA)
        const headers = { headers: { cookie: owner.cookie } }

        // Upload a text file, a PNG image, a PDF and an oversized text file
        async function uploadFile(
            name: string,
            body: string | Uint8Array<ArrayBuffer>,
            content_type: string
        ) {
            const bytes =
                typeof body === "string" ? new TextEncoder().encode(body) : body
            const started = await setup.client.api.files.uploads.$post(
                {
                    json: {
                        folder_id: null,
                        name,
                        content_type,
                        size: bytes.length
                    }
                },
                headers
            )
            if (started.status !== 201) {
                throw new Error(`Upload failed to start: ${started.status}`)
            }
            const { id } = await started.json()
            await memory.store.put(`files/${id}`, bytes, content_type)
            const done = await setup.client.api.files.uploads[
                ":file_id"
            ].done.$post({ param: { file_id: id } }, headers)
            expect(done.status).toBe(200)
            return id
        }

        const note_id = await uploadFile(
            "Notes.txt",
            "Hello from Your files",
            "text/plain"
        )
        const png_bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
        const png_id = await uploadFile("Logo.png", png_bytes, "image/png")
        const pdf_id = await uploadFile(
            "Quote.pdf",
            "%PDF-1.7",
            "application/pdf"
        )
        const big_id = await uploadFile(
            "Huge.txt",
            new Uint8Array(LARGEST_MCP_FILE + 1).fill(65),
            "text/plain"
        )
        await memory.store.put(
            "visitor-salt/today.json",
            JSON.stringify({ salt: "day-1" }),
            "application/json"
        )

        const mcp = mcpWith(setup.api)
        async function connectAs(email: string, scopes?: AgentScope[]) {
            const token = await standInAgentToken({
                user_id: await userIdOf(setup, email),
                resource: RESOURCE,
                scopes
            })
            const client = new Client({ name: "test", version: "1.0.0" })
            await client.connect(
                new StreamableHTTPClientTransport(
                    new URL("http://localhost/admin/mcp"),
                    {
                        fetch: async (url, init) =>
                            await mcp.request(url, init),
                        requestInit: {
                            headers: { Authorization: `Bearer ${token}` }
                        }
                    }
                )
            )
            return client
        }

        // Read-only owner connection can read supported text, kept JSON and PNG
        const reader = await connectAs(ADA, ["read"])
        const textOf = (result: Awaited<ReturnType<Client["callTool"]>>) =>
            (Array.isArray(result.content) ? result.content : [])
                .map((part: { text?: string }) => part.text ?? "")
                .join("\n")

        const note = await reader.callTool({
            name: "call_api",
            arguments: { method: "GET", path: `/api/files/${note_id}/download` }
        })
        expect(note.isError).toBe(false)
        expect(textOf(note)).toBe("200\n\nHello from Your files")
        expect(textOf(note)).not.toContain("bucket.test")

        const kept = await reader.callTool({
            name: "call_api",
            arguments: {
                method: "GET",
                path: "/api/files/kept/visitor-salt/download",
                query: { path: "visitor-salt/today.json" }
            }
        })
        expect(kept.isError).toBe(false)
        expect(textOf(kept)).toBe('200\n\n{"salt":"day-1"}')

        const png = await reader.callTool({
            name: "call_api",
            arguments: { method: "GET", path: `/api/files/${png_id}/download` }
        })
        expect(png.isError).toBe(false)
        expect(png.content).toEqual([
            { type: "text", text: "200 image/png" },
            {
                type: "image",
                data: Buffer.from(png_bytes).toString("base64"),
                mimeType: "image/png"
            }
        ])

        // Unsupported format explains plainly and leaks no storage URL
        const pdf = await reader.callTool({
            name: "call_api",
            arguments: { method: "GET", path: `/api/files/${pdf_id}/download` }
        })
        expect(pdf.isError).toBe(true)
        expect(textOf(pdf)).toContain("unsupported-format")
        expect(textOf(pdf)).toContain("application/pdf")
        expect(textOf(pdf)).not.toContain("bucket.test")

        // Oversized file is refused cleanly
        const big = await reader.callTool({
            name: "call_api",
            arguments: { method: "GET", path: `/api/files/${big_id}/download` }
        })
        expect(big.isError).toBe(true)
        expect(textOf(big)).toContain("too-large")
        expect(textOf(big)).not.toContain("bucket.test")

        // Presign was never called for any MCP read
        expect(presign_get).not.toHaveBeenCalled()
        await reader.close()

        // A role without `files: read` is refused under the same permissions
        await logInAs(setup, "maria@example.com", "member")
        const forbidden = await connectAs("maria@example.com", ["read"])
        const denied = await forbidden.callTool({
            name: "call_api",
            arguments: { method: "GET", path: `/api/files/${note_id}/download` }
        })
        expect(denied.isError).toBe(true)
        expect(textOf(denied)).toMatch(/^403/)
        expect(textOf(denied)).toContain("not-permitted")
        expect(presign_get).not.toHaveBeenCalled()
        await forbidden.close()

        // A normal browser request still redirects to the bucket
        const direct = await setup.api.request(
            `http://localhost/api/files/${note_id}/download`,
            headers
        )
        expect(direct.status).toBe(302)
        expect(direct.headers.get("location")).toContain("https://bucket.test/")
        expect(presign_get).toHaveBeenCalledOnce()
    })
})
