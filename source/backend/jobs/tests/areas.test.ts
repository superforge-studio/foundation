import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { Hono } from "hono"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { z } from "zod"
import { withVariables } from "@/backend"
import type { Access } from "@/backend/auth/access"
import { ACCESS } from "@/backend/auth/app"
import { permitted } from "@/backend/auth/logged-in"
import type { ApiEnvironment } from "@/backend/context"
import { requestOrigin, standInAgentToken } from "@/backend/infra"
import { mcpWith } from "@/backend/mcp"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { job_requests } from "@/database/schema"
import {
    allowsAreas,
    type Grant,
    granted,
    requiredAreas,
    type TeamRole
} from "@/utilities/permissions"
import { api_failure } from "@/utilities/schemas/failures"
import { mayApproveJob } from "@/utilities/schemas/jobs"
import { defineJob, NOTHING_OUTSIDE } from "../define"
import { listRequests } from "../read"
import { notStarted, startJob } from "../start"
import {
    type As,
    apiToken,
    approve,
    asClaude,
    failedRun,
    fromAnotherArea,
    heldBy,
    listJobs,
    owner,
    sampleJobs,
    seenOn,
    send,
    start
} from "./support/jobs"

// Extra permission areas declared on jobs (`defineJob({ areas })`):
// API and MCP discovery, read-only and no-area roles, safe refusals before
// planning or saving requests, approval/decline/retry re-checks against
// current permissions, request visibility and authorized status readback,
// and legacy compatibility for jobs with no extra areas.
// Synthetic fixtures only, using generic example jobs over Foundation's own
// areas (`files`, `team`, `workflows`, `jobs`).

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
    vi.restoreAllMocks()
})

type Setup = Awaited<ReturnType<typeof testApi>>

const SECRET_FILE_LABEL = "Private Folder Alpha — synthetic-only-42"

// Generic example jobs covering write-area, read-area, held-approval, and
// multi-area declarations, with spies to prove refused calls never plan or
// weigh anything
function areaJobs() {
    const calls = {
        archive_plan: 0,
        archive_outside: 0,
        share_plan: 0,
        share_outside: 0
    }
    const archive_files = defineJob({
        name: "archive-files",
        description: "Archives inactive files in a synthetic folder.",
        areas: { files: "write" },
        input: z.object({ folder: z.string().default("general") }),
        plan: async (_database, { folder }) => {
            calls.archive_plan += 1
            return {
                summary: `Would archive 2 files in ${folder} (${SECRET_FILE_LABEL}).`,
                changes: 2
            }
        },
        outside: () => {
            calls.archive_outside += 1
            return NOTHING_OUTSIDE
        },
        title: ({ folder }) => `Archive ${folder} (${SECRET_FILE_LABEL})`,
        run: async () => ({ archived: 2 })
    })
    const audit_files = defineJob({
        name: "audit-files",
        description: "Checks file checksums without changing any file.",
        areas: { files: "read" },
        input: z.object({ folder: z.string().default("general") }),
        plan: async (_database, { folder }) => ({
            summary: `Would check 3 files in ${folder} (${SECRET_FILE_LABEL}).`,
            changes: 0
        }),
        outside: () => NOTHING_OUTSIDE,
        run: async () => ({ checked: 3 })
    })
    const share_file_bundle = defineJob({
        name: "share-file-bundle",
        description: "Shares a file bundle externally, requiring approval.",
        areas: { files: "write" },
        input: z.object({ bundle: z.string() }),
        plan: async (_database, { bundle }) => {
            calls.share_plan += 1
            return {
                summary: `Would share ${bundle} (${SECRET_FILE_LABEL}) with 1 recipient.`,
                changes: 1
            }
        },
        outside: () => {
            calls.share_outside += 1
            return { reaches_people: true, cost: 12 }
        },
        title: ({ bundle }) => `Share ${bundle} (${SECRET_FILE_LABEL})`,
        run: async () => ({ shared: 1 })
    })
    const sync_team_files = defineJob({
        name: "sync-team-files",
        description: "Matches team entries with file folders.",
        areas: { team: "read", files: "write" },
        input: z.object({}),
        plan: async () => ({
            summary: `Would sync team folders (${SECRET_FILE_LABEL}).`,
            changes: 1
        }),
        outside: () => NOTHING_OUTSIDE,
        run: async () => ({ synced: 1 })
    })
    listJobs([archive_files, audit_files, share_file_bundle, sync_team_files])
    return {
        calls,
        archive_files,
        audit_files,
        share_file_bundle,
        sync_team_files
    }
}

// Runs a callback with an isolated authorized MCP client connected to
// `mcpWith(setup.api)` using the given Authorization header
async function withMcp(
    setup: Setup,
    authorization: string,
    run: (tools: {
        list: (path?: string) => Promise<string>
        call: (
            method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
            path: string,
            body?: unknown
        ) => Promise<{ status: number; raw: string; json: unknown }>
    }) => Promise<void>
) {
    const mcp = mcpWith(setup.api)
    const client = new Client({ name: "areas-test", version: "1.0.0" })
    await client.connect(
        new StreamableHTTPClientTransport(
            new URL("http://localhost/admin/mcp"),
            {
                fetch: async (url, init) => await mcp.request(url, init),
                requestInit: { headers: { Authorization: authorization } }
            }
        )
    )
    const textOf = (result: Awaited<ReturnType<Client["callTool"]>>) =>
        (Array.isArray(result.content) ? result.content : [])
            .map((part: { text?: string }) => part.text ?? "")
            .join("\n")
    try {
        await run({
            list: async (path) =>
                textOf(
                    await client.callTool({
                        name: "list_routes",
                        arguments: path === undefined ? {} : { path }
                    })
                ),
            call: async (method, path, body) => {
                const raw = textOf(
                    await client.callTool({
                        name: "call_api",
                        arguments:
                            body === undefined
                                ? { method, path }
                                : { method, path, body }
                    })
                )
                const split = raw.indexOf("\n\n")
                const status = Number(raw.slice(0, split))
                const body_text = raw.slice(split + 2)
                return { status, raw, json: JSON.parse(body_text) }
            }
        })
    } finally {
        await client.close()
    }
}

async function setupWithMember(member: Grant) {
    const roles: Access["roles"] = { ...ACCESS.roles, member }
    const setup = await testApi({ access: { team: [], roles } })
    const ada = await owner(setup)
    const grace = await logInAs(setup, "grace@example.com", "member")
    const grace_browser: As = { cookie: grace.cookie }
    const grace_token = await apiToken(setup, grace.cookie)
    const grace_claude = await asClaude(grace.id)
    return {
        setup,
        roles,
        ada,
        grace: {
            ...grace,
            browser: grace_browser,
            token: grace_token,
            claude: grace_claude
        }
    }
}

async function jobRuns(setup: Setup) {
    const queued = await setup.queued()
    return [
        ...setup.started.map((run) => run.workflow),
        ...setup.retried,
        ...queued
            .filter((run) => run.workflow.startsWith("job-"))
            .map((run) => run.workflow)
    ]
}

describe("shared permission helpers and defineJob validation", () => {
    test("requiredAreas, allowsAreas and mayApproveJob enforce read vs declared levels", () => {
        const requirements = { team: "read", files: "write" } as const
        expect(requiredAreas(requirements, "read")).toEqual([
            ["team", "read"],
            ["files", "read"]
        ])
        expect(requiredAreas(requirements, "declared")).toEqual([
            ["team", "read"],
            ["files", "write"]
        ])
        expect(requiredAreas({}, "declared")).toEqual([])

        const no_files = granted({ jobs: "write", team: "read" })
        const read_files = granted({
            jobs: "write",
            team: "read",
            files: "read"
        })
        const write_files = granted({
            jobs: "write",
            team: "read",
            files: "write"
        })
        const read_jobs = granted({
            jobs: "read",
            team: "read",
            files: "write"
        })

        expect(allowsAreas(no_files, requirements, "read")).toBe(false)
        expect(allowsAreas(read_files, requirements, "read")).toBe(true)
        expect(allowsAreas(read_files, requirements, "declared")).toBe(false)
        expect(allowsAreas(write_files, requirements, "declared")).toBe(true)

        expect(mayApproveJob(no_files, requirements)).toBe(false)
        expect(mayApproveJob(read_files, requirements)).toBe(false)
        expect(mayApproveJob(read_jobs, requirements)).toBe(false)
        expect(mayApproveJob(write_files, requirements)).toBe(true)
        expect(mayApproveJob(granted({ jobs: "write" }))).toBe(true)
    })

    test("defineJob rejects unknown areas or none passed past typecheck", () => {
        const base = {
            name: "bad-areas",
            description: "Invalid area declaration.",
            input: z.object({}),
            plan: async () => ({ summary: "Nothing.", changes: 0 }),
            outside: () => NOTHING_OUTSIDE,
            run: async () => null
        }
        expect(() =>
            defineJob({
                ...base,
                // @ts-expect-error unknown area should throw at definition time
                areas: { nonexistent: "write" }
            })
        ).toThrow('Unknown job area: "nonexistent"')
        expect(() =>
            defineJob({
                ...base,
                // @ts-expect-error "none" is not a valid requirement level
                areas: { files: "none" }
            })
        ).toThrow('must require "read" or "write"')
    })
})

describe("authorized MCP discovery and read-only tokens", () => {
    test("exposes job areas in GET /api/jobs and honors read-only MCP scopes", async () => {
        const { setup, ada, grace } = await setupWithMember({
            jobs: "write",
            workflows: "write"
        })
        areaJobs()

        // Authorized act-capable MCP client sees routes and discovers job areas
        await withMcp(
            setup,
            grace.claude.Authorization ?? "",
            async ({ list, call }) => {
                const job_routes = await list("/api/jobs")
                expect(job_routes).toContain("GET /api/jobs (jobs: read)")
                expect(job_routes).toContain(
                    "POST /api/jobs/:name (jobs: write)"
                )
                expect(job_routes).toContain("extra permission areas")
                expect(job_routes).toContain("at least read of each")
                expect(job_routes).not.toContain("/approve")
                expect(job_routes).not.toContain("/decline")
                expect(job_routes).not.toContain("/review")

                const workflow_routes = await list("/api/workflows")
                expect(workflow_routes).toContain(
                    "POST /api/workflows/runs/:id/retry (workflows: write)"
                )
                expect(workflow_routes).toContain("extra areas")

                const discovered = await call("GET", "/api/jobs")
                expect(discovered.status).toBe(200)
                const { jobs } = z
                    .object({
                        jobs: z.array(
                            z.object({
                                name: z.string(),
                                areas: z.record(z.string(), z.string())
                            })
                        )
                    })
                    .parse(discovered.json)
                const by_name = new Map(jobs.map((job) => [job.name, job]))
                expect(by_name.get("prune-sessions")?.areas).toEqual({})
                expect(by_name.get("archive-files")?.areas).toEqual({
                    files: "write"
                })
                expect(by_name.get("audit-files")?.areas).toEqual({
                    files: "read"
                })
                expect(by_name.get("share-file-bundle")?.areas).toEqual({
                    files: "write"
                })
                expect(by_name.get("sync-team-files")?.areas).toEqual({
                    team: "read",
                    files: "write"
                })
            }
        )

        // Read-only MCP token can discover via GET /api/jobs, sees no POST
        // routes, and is refused read-only on POST
        const read_only_token = await standInAgentToken({
            user_id: ada.id,
            resource: "http://localhost/admin/mcp",
            origin: "http://localhost",
            scopes: ["read"]
        })
        await withMcp(
            setup,
            `Bearer ${read_only_token}`,
            async ({ list, call }) => {
                const job_routes = await list("/api/jobs")
                expect(job_routes).toContain("GET /api/jobs (jobs: read)")
                expect(job_routes).not.toContain("POST /api/jobs/:name")

                const discovered = await call("GET", "/api/jobs")
                expect(discovered.status).toBe(200)

                const refused = await call("POST", "/api/jobs/archive-files", {
                    input: {},
                    dry_run: true
                })
                expect(refused.status).toBe(403)
                expect(api_failure.parse(refused.json).error.reason).toBe(
                    "read-only"
                )
            }
        )
    })
})

describe("role with jobs write and no access to the declared area", () => {
    test("refuses dry run, start, resubmit, custom route, retry, review, approve and decline with no data leaked or side effects", async () => {
        const { setup, ada, grace } = await setupWithMember({
            jobs: "write",
            workflows: "write"
        })
        const { calls, archive_files, share_file_bundle } = areaJobs()
        const { mail_letters } = sampleJobs()

        // Owner creates a waiting request for the area-gated job and one for a
        // legacy no-area job, plus stopped runs for both
        const held_share = await heldBy(
            await start(setup, ada.token, "share-file-bundle", {
                bundle: "Q4-export"
            })
        )
        const held_legacy = await heldBy(
            await start(setup, ada.token, "mail-letters", { batch: "October" })
        )
        const ada_seen = await seenOn(setup, ada.browser, held_share.request_id)
        const calls_after_owner_setup = { ...calls }
        failedRun(setup, {
            id: "failed-archive",
            workflow: archive_files.workflow.name,
            input: { folder: "finance" }
        })
        failedRun(setup, {
            id: "failed-share",
            workflow: share_file_bundle.workflow.name,
            input: { bundle: "Q4-export" }
        })

        const requests_before = await setup.database.select().from(job_requests)

        // 1. Dry run refused before planning (even with invalid input), across
        // browser, API token and MCP
        const bad_input_dry = await send(
            setup,
            grace.browser,
            "POST",
            "/api/jobs/archive-files",
            { input: { folder: 12345 }, dry_run: true }
        )
        expect(bad_input_dry.status).toBe(403)
        expect(
            api_failure.parse(await bad_input_dry.json()).error
        ).toMatchObject({
            reason: "not-permitted",
            area: "files",
            level: "read"
        })
        const bad_input_start = await start(
            setup,
            grace.browser,
            "archive-files",
            { folder: 12345 }
        )
        expect(bad_input_start.status).toBe(403)
        expect(
            api_failure.parse(await bad_input_start.json()).error
        ).toMatchObject({
            reason: "not-permitted",
            area: "files",
            level: "write"
        })
        for (const as of [grace.browser, grace.token, grace.claude]) {
            const dry_run = await send(
                setup,
                as,
                "POST",
                "/api/jobs/archive-files",
                { input: { folder: "finance" }, dry_run: true }
            )
            expect(dry_run.status).toBe(403)
            const text = await dry_run.text()
            expect(text).not.toContain(SECRET_FILE_LABEL)
            expect(api_failure.parse(JSON.parse(text)).error).toEqual({
                reason: "not-permitted",
                message: "As a member, you can't see files here",
                area: "files",
                level: "read"
            })
        }
        await withMcp(
            setup,
            grace.token.Authorization ?? "",
            async ({ call }) => {
                const dry_run = await call("POST", "/api/jobs/archive-files", {
                    input: { folder: "finance" },
                    dry_run: true
                })
                expect(dry_run.status).toBe(403)
                expect(dry_run.raw).not.toContain(SECRET_FILE_LABEL)
                expect(api_failure.parse(dry_run.json).error).toMatchObject({
                    reason: "not-permitted",
                    area: "files",
                    level: "read"
                })

                // Start and resubmitting an already-waiting held job are refused
                const started = await call("POST", "/api/jobs/archive-files", {
                    input: { folder: "finance" },
                    dry_run: false
                })
                expect(started.status).toBe(403)
                expect(api_failure.parse(started.json).error).toMatchObject({
                    reason: "not-permitted",
                    area: "files",
                    level: "write"
                })

                const resubmitted = await call(
                    "POST",
                    "/api/jobs/share-file-bundle",
                    { input: { bundle: "Q4-export" }, dry_run: false }
                )
                expect(resubmitted.status).toBe(403)
                expect(resubmitted.raw).not.toContain("/admin/approve/")
                expect(resubmitted.raw).not.toContain(SECRET_FILE_LABEL)
                expect(api_failure.parse(resubmitted.json).error).toMatchObject(
                    {
                        reason: "not-permitted",
                        area: "files",
                        level: "write"
                    }
                )

                // Retrying failed runs of both jobs is refused
                for (const run_id of ["failed-archive", "failed-share"]) {
                    const retried = await call(
                        "POST",
                        `/api/workflows/runs/${run_id}/retry`
                    )
                    expect(retried.status).toBe(403)
                    expect(retried.raw).not.toContain("/admin/approve/")
                    expect(api_failure.parse(retried.json).error).toMatchObject(
                        {
                            reason: "not-permitted",
                            area: "files",
                            level: "write"
                        }
                    )
                }
            }
        )

        // 2. Starting through a route of another area (`startJob`) is refused too
        const from_workflows = fromAnotherArea(setup, archive_files, {
            folder: "finance"
        })
        const custom_refused = await from_workflows(grace.browser)
        expect(custom_refused.status).toBe(403)
        expect(api_failure.parse(await custom_refused.json()).error).toEqual({
            reason: "not-permitted",
            message: "As a member, you can't change files here",
            area: "files",
            level: "write"
        })

        // 3. Request listing omits the inaccessible area-gated request (and
        // Needs You `mode: "approve"` does too), while still listing the legacy
        // request
        const listed = await send(
            setup,
            grace.browser,
            "GET",
            "/api/jobs/requests"
        )
        expect(listed.status).toBe(200)
        const listed_text = await listed.text()
        expect(listed_text).not.toContain(SECRET_FILE_LABEL)
        expect(listed_text).not.toContain(held_share.request_id)
        expect(listed_text).toContain(held_legacy.request_id)

        const cards = await listRequests(
            {
                database: setup.database,
                workflows: setup.variables.workflows,
                permissions: granted({ jobs: "write", workflows: "write" })
            },
            { state: "waiting", origin: "http://localhost", mode: "approve" }
        )
        expect(cards.map((card) => card.id)).toEqual([held_legacy.request_id])

        // 4. Direct read of the inaccessible request returns 404 with no leak
        const read = await send(
            setup,
            grace.browser,
            "GET",
            `/api/jobs/requests/${held_share.request_id}`
        )
        expect(read.status).toBe(404)
        expect(await read.text()).not.toContain(SECRET_FILE_LABEL)

        // Legacy request is still readable
        const read_legacy = await send(
            setup,
            grace.browser,
            "GET",
            `/api/jobs/requests/${held_legacy.request_id}`
        )
        expect(read_legacy.status).toBe(200)

        // 5. Review, approve and decline are all refused before planning/effects
        const reviewed = await send(
            setup,
            grace.browser,
            "GET",
            `/api/jobs/requests/${held_share.request_id}/review`
        )
        expect(reviewed.status).toBe(403)
        const reviewed_text = await reviewed.text()
        expect(reviewed_text).not.toContain(SECRET_FILE_LABEL)
        expect(api_failure.parse(JSON.parse(reviewed_text)).error).toEqual({
            reason: "not-permitted",
            message: "As a member, you can't see files here",
            area: "files",
            level: "read"
        })

        const approved = await approve(
            setup,
            grace.browser,
            held_share.request_id,
            ada_seen
        )
        expect(approved.status).toBe(403)
        expect(api_failure.parse(await approved.json()).error).toEqual({
            reason: "not-permitted",
            message: "As a member, you can't change files here",
            area: "files",
            level: "write"
        })

        const declined = await send(
            setup,
            grace.browser,
            "POST",
            `/api/jobs/requests/${held_share.request_id}/decline`
        )
        expect(declined.status).toBe(403)
        expect(api_failure.parse(await declined.json()).error).toEqual({
            reason: "not-permitted",
            message: "As a member, you can't change files here",
            area: "files",
            level: "write"
        })

        // 6. Prove zero planning/weighing calls, zero runs, and zero database
        // changes (not even joining `also_asked_by`)
        expect(calls).toEqual(calls_after_owner_setup)
        expect(await jobRuns(setup)).toEqual([])
        expect(await setup.database.select().from(job_requests)).toEqual(
            requests_before
        )
        expect(setup.runs.get("failed-archive")?.status).toBe("failed")
        expect(setup.runs.get("failed-share")?.status).toBe("failed")

        // 7. Legacy jobs without `areas` still work for this role, and decided
        // area-gated requests stay hidden in approved/declined lists too
        expect(
            (await start(setup, grace.token, "prune-sessions", {})).status
        ).toBe(202)
        const legacy_dry = await send(
            setup,
            grace.token,
            "POST",
            `/api/jobs/${mail_letters.name}`,
            { input: { batch: "October" }, dry_run: true }
        )
        expect(legacy_dry.status).toBe(200)

        // Owner approves the held area-gated request and declines a second one;
        // Grace still cannot see either in historical lists or by direct ID
        expect(
            (await approve(setup, ada.browser, held_share.request_id, ada_seen))
                .status
        ).toBe(200)
        const held_share_two = await heldBy(
            await start(setup, ada.token, "share-file-bundle", {
                bundle: "Q1-export"
            })
        )
        expect(
            (
                await send(
                    setup,
                    ada.browser,
                    "POST",
                    `/api/jobs/requests/${held_share_two.request_id}/decline`
                )
            ).status
        ).toBe(200)
        for (const state of ["approved", "declined"] as const) {
            const history = await send(
                setup,
                grace.browser,
                "GET",
                `/api/jobs/requests?state=${state}`
            )
            expect(history.status).toBe(200)
            const body = await history.text()
            expect(body).not.toContain(SECRET_FILE_LABEL)
            expect(body).not.toContain(held_share.request_id)
            expect(body).not.toContain(held_share_two.request_id)
        }
        expect(
            (
                await send(
                    setup,
                    grace.browser,
                    "GET",
                    `/api/jobs/requests/${held_share.request_id}`
                )
            ).status
        ).toBe(404)

        // Workflow keeps standard job/schedule/recovery metadata intact
        expect(share_file_bundle.workflow).toMatchObject({
            job: true,
            on: [],
            schedule: null
        })
    })

    test("also refuses a read-declared job when the role lacks read access to that area", async () => {
        const { setup, grace } = await setupWithMember({
            jobs: "write",
            workflows: "write"
        })
        const { audit_files } = areaJobs()
        failedRun(setup, {
            id: "failed-audit",
            workflow: audit_files.workflow.name,
            input: { folder: "finance" }
        })

        const dry_run = await send(
            setup,
            grace.token,
            "POST",
            "/api/jobs/audit-files",
            { input: { folder: "finance" }, dry_run: true }
        )
        expect(dry_run.status).toBe(403)
        expect(api_failure.parse(await dry_run.json()).error).toMatchObject({
            reason: "not-permitted",
            area: "files",
            level: "read"
        })

        const started = await start(setup, grace.token, "audit-files", {
            folder: "finance"
        })
        expect(started.status).toBe(403)
        expect(api_failure.parse(await started.json()).error).toMatchObject({
            reason: "not-permitted",
            area: "files",
            level: "read"
        })

        const retried = await send(
            setup,
            grace.token,
            "POST",
            "/api/workflows/runs/failed-audit/retry"
        )
        expect(retried.status).toBe(403)
        expect(api_failure.parse(await retried.json()).error).toMatchObject({
            reason: "not-permitted",
            area: "files",
            level: "read"
        })
        expect(await jobRuns(setup)).toEqual([])
    })
})

describe("role with jobs write and read-only access to the declared area", () => {
    test("may dry-run and review a write-area job, but cannot start, retry, approve or decline it", async () => {
        const { setup, ada, grace } = await setupWithMember({
            jobs: "write",
            workflows: "write",
            files: "read"
        })
        const { archive_files, audit_files, share_file_bundle } = areaJobs()

        const held_share = await heldBy(
            await start(setup, ada.token, "share-file-bundle", {
                bundle: "Q4-export"
            })
        )
        failedRun(setup, {
            id: "failed-archive",
            workflow: archive_files.workflow.name,
            input: { folder: "finance" }
        })
        failedRun(setup, {
            id: "failed-audit",
            workflow: audit_files.workflow.name,
            input: { folder: "finance" }
        })

        // Dry run is allowed (read of `files`)
        await withMcp(
            setup,
            grace.token.Authorization ?? "",
            async ({ call }) => {
                const dry_run = await call("POST", "/api/jobs/archive-files", {
                    input: { folder: "finance" },
                    dry_run: true
                })
                expect(dry_run.status).toBe(200)
                expect(dry_run.json).toMatchObject({
                    dry_run: true,
                    plan: { changes: 2 }
                })

                // Start is refused (`files: write` required)
                const started = await call("POST", "/api/jobs/archive-files", {
                    input: { folder: "finance" },
                    dry_run: false
                })
                expect(started.status).toBe(403)
                expect(api_failure.parse(started.json).error).toMatchObject({
                    reason: "not-permitted",
                    area: "files",
                    level: "write"
                })

                // Retry of write-area job is refused
                const retried = await call(
                    "POST",
                    "/api/workflows/runs/failed-archive/retry"
                )
                expect(retried.status).toBe(403)
                expect(api_failure.parse(retried.json).error).toMatchObject({
                    reason: "not-permitted",
                    area: "files",
                    level: "write"
                })

                // Read-declared job (`areas: { files: "read" }`) CAN start & retry
                const audit_started = await call(
                    "POST",
                    "/api/jobs/audit-files",
                    { input: { folder: "finance" }, dry_run: false }
                )
                expect(audit_started.status).toBe(202)
                const audit_retried = await call(
                    "POST",
                    "/api/workflows/runs/failed-audit/retry"
                )
                expect(audit_retried.status).toBe(200)
            }
        )

        // Can read request and review its dry run, with `areas` exposed,
        // while `mode: "approve"` (Needs You approver cards) omits it
        const read = await send(
            setup,
            grace.browser,
            "GET",
            `/api/jobs/requests/${held_share.request_id}`
        )
        expect(read.status).toBe(200)
        expect(await read.json()).toMatchObject({
            request: {
                id: held_share.request_id,
                job: share_file_bundle.name,
                areas: { files: "write" }
            }
        })

        const cards = await listRequests(
            {
                database: setup.database,
                workflows: setup.variables.workflows,
                permissions: granted({
                    jobs: "write",
                    workflows: "write",
                    files: "read"
                })
            },
            { state: "waiting", origin: "http://localhost", mode: "approve" }
        )
        expect(cards).toEqual([])

        const seen = await seenOn(setup, grace.browser, held_share.request_id)
        expect(seen.length).toBeGreaterThan(0)

        // Even with the fresh `seen` from review, approve and decline are refused
        const approved = await approve(
            setup,
            grace.browser,
            held_share.request_id,
            seen
        )
        expect(approved.status).toBe(403)
        expect(api_failure.parse(await approved.json()).error).toEqual({
            reason: "not-permitted",
            message: "As a member, you can't change files here",
            area: "files",
            level: "write"
        })

        const declined = await send(
            setup,
            grace.browser,
            "POST",
            `/api/jobs/requests/${held_share.request_id}/decline`
        )
        expect(declined.status).toBe(403)
        expect(api_failure.parse(await declined.json()).error).toEqual({
            reason: "not-permitted",
            message: "As a member, you can't change files here",
            area: "files",
            level: "write"
        })

        // Only the read-declared audit job ran; share-file-bundle is still waiting
        const [saved] = await setup.database.select().from(job_requests)
        expect(saved?.state).toBe("waiting")
        expect(setup.started.map((run) => run.workflow)).toEqual([
            "job-audit-files"
        ])
        expect(setup.retried).toEqual(["failed-audit"])
    })
})

describe("valid roles, multi-area jobs, authorized readback and permission downgrade re-checks", () => {
    test("valid roles complete the full lifecycle and multi-area jobs enforce every listed area", async () => {
        const { setup, grace } = await setupWithMember({
            jobs: "write",
            workflows: "write",
            files: "write"
        })
        const { archive_files, share_file_bundle } = areaJobs()
        failedRun(setup, {
            id: "failed-archive",
            workflow: archive_files.workflow.name,
            input: { folder: "finance" }
        })

        // Member with `files: write` can dry-run, start, retry, review, approve
        await withMcp(
            setup,
            grace.claude.Authorization ?? "",
            async ({ call }) => {
                const dry_run = await call("POST", "/api/jobs/archive-files", {
                    input: { folder: "finance" },
                    dry_run: true
                })
                expect(dry_run.status).toBe(200)

                const started = await call("POST", "/api/jobs/archive-files", {
                    input: { folder: "finance" },
                    dry_run: false
                })
                expect(started.status).toBe(202)

                const retried = await call(
                    "POST",
                    "/api/workflows/runs/failed-archive/retry"
                )
                expect(retried.status).toBe(200)

                // Multi-area job (`team: read`, `files: write`) still refuses
                // because this role lacks `team: read`
                const missing_team = await call(
                    "POST",
                    "/api/jobs/sync-team-files",
                    { input: {}, dry_run: true }
                )
                expect(missing_team.status).toBe(403)
                expect(
                    api_failure.parse(missing_team.json).error
                ).toMatchObject({
                    reason: "not-permitted",
                    area: "team",
                    level: "read"
                })

                // Held job returns full approval link, and asker reads back status
                const held_call = await call(
                    "POST",
                    "/api/jobs/share-file-bundle",
                    { input: { bundle: "Q4-export" }, dry_run: false }
                )
                expect(held_call.status).toBe(403)
                const error = api_failure.parse(held_call.json).error
                expect(error.reason).toBe("needs-approval")
                expect(error.request_id).toBeDefined()
                const request_id = error.request_id ?? ""

                const status = await call(
                    "GET",
                    `/api/jobs/requests/${request_id}`
                )
                expect(status.status).toBe(200)
                expect(status.json).toMatchObject({
                    request: {
                        id: request_id,
                        job: share_file_bundle.name,
                        state: "waiting",
                        areas: { files: "write" }
                    }
                })
            }
        )

        // Member approves the held request in browser, then reads back approved status
        const [saved] = await setup.database.select().from(job_requests)
        const request_id = saved?.id ?? ""
        const seen = await seenOn(setup, grace.browser, request_id)
        const approved = await approve(setup, grace.browser, request_id, seen)
        expect(approved.status).toBe(200)

        const after = await send(
            setup,
            grace.claude,
            "GET",
            `/api/jobs/requests/${request_id}`
        )
        expect(after.status).toBe(200)
        expect(await after.json()).toMatchObject({
            request: {
                id: request_id,
                state: "approved",
                run_id: `job-request-${request_id}`
            }
        })
        expect((await setup.queued()).map((run) => run.workflow)).toContain(
            "job-share-file-bundle"
        )
    })

    test("asker from another area without jobs access keeps authorized status readback, even with a read-only token", async () => {
        const { setup, ada, grace } = await setupWithMember({
            workflows: "write",
            files: "write"
        })
        const { share_file_bundle } = areaJobs()
        const share = fromAnotherArea(setup, share_file_bundle, {
            bundle: "Q4-export"
        })

        const held = await heldBy(await share(grace.token))
        const read_only = await apiToken(setup, grace.cookie, ["read"])

        // Asker reads back status while waiting (no `jobs: read` needed, and
        // `read`-only token is enough for status readback)
        const waiting = await send(
            setup,
            read_only,
            "GET",
            `/api/jobs/requests/${held.request_id}`
        )
        expect(waiting.status).toBe(200)
        expect(await waiting.json()).toMatchObject({
            request: { id: held.request_id, state: "waiting" }
        })

        // Owner approves; asker reads back approved status
        const seen = await seenOn(setup, ada.browser, held.request_id)
        expect(
            (await approve(setup, ada.browser, held.request_id, seen)).status
        ).toBe(200)
        const approved = await send(
            setup,
            read_only,
            "GET",
            `/api/jobs/requests/${held.request_id}`
        )
        expect(approved.status).toBe(200)
        expect(await approved.json()).toMatchObject({
            request: { id: held.request_id, state: "approved" }
        })
    })

    test("checks current permissions again on approval, decline, retry, resubmit and readback after a role downgrade", async () => {
        const mutable_roles: Record<TeamRole, Grant> = {
            ...ACCESS.roles,
            member: { jobs: "write", workflows: "write", files: "write" }
        }
        const setup = await testApi({
            access: {
                team: [],
                roles: mutable_roles
            }
        })
        const grace = await logInAs(setup, "grace@example.com", "member")
        const grace_browser: As = { cookie: grace.cookie }
        const grace_token = await apiToken(setup, grace.cookie)
        const { archive_files, share_file_bundle } = areaJobs()

        // While permitted, Grace creates a waiting request, fetches `seen`,
        // and also has a failed run and a waiting retry request
        const held = await heldBy(
            await start(setup, grace_token, "share-file-bundle", {
                bundle: "Q4-export"
            })
        )
        const fresh_seen = await seenOn(setup, grace_browser, held.request_id)

        failedRun(setup, {
            id: "failed-archive",
            workflow: archive_files.workflow.name,
            input: { folder: "finance" }
        })
        failedRun(setup, {
            id: "failed-share",
            workflow: share_file_bundle.workflow.name,
            input: { bundle: "Q4-export" }
        })
        const held_retry = await heldBy(
            await send(
                setup,
                grace_token,
                "POST",
                "/api/workflows/runs/failed-share/retry"
            )
        )
        const retry_seen = await seenOn(
            setup,
            grace_browser,
            held_retry.request_id
        )

        // Downgrade member from `files: write` to `files: read`
        mutable_roles.member = {
            jobs: "write",
            workflows: "write",
            files: "read"
        }

        // Approve (start & retry), decline, retry and resubmit are all refused
        expect(
            (await approve(setup, grace_browser, held.request_id, fresh_seen))
                .status
        ).toBe(403)
        expect(
            (
                await approve(
                    setup,
                    grace_browser,
                    held_retry.request_id,
                    retry_seen
                )
            ).status
        ).toBe(403)
        expect(
            (
                await send(
                    setup,
                    grace_browser,
                    "POST",
                    `/api/jobs/requests/${held.request_id}/decline`
                )
            ).status
        ).toBe(403)
        expect(
            (
                await send(
                    setup,
                    grace_token,
                    "POST",
                    "/api/workflows/runs/failed-archive/retry"
                )
            ).status
        ).toBe(403)
        expect(
            (
                await start(setup, grace_token, "share-file-bundle", {
                    bundle: "Q4-export"
                })
            ).status
        ).toBe(403)
        // Still keeps status readback while `files: read` remains
        expect(
            (
                await send(
                    setup,
                    grace_token,
                    "GET",
                    `/api/jobs/requests/${held.request_id}`
                )
            ).status
        ).toBe(200)

        // Downgrade member further to no `files` access at all
        mutable_roles.member = { jobs: "write", workflows: "write" }

        // Now even the former asker's readback, list and review are blocked
        expect(
            (
                await send(
                    setup,
                    grace_token,
                    "GET",
                    `/api/jobs/requests/${held.request_id}`
                )
            ).status
        ).toBe(404)
        expect(
            await (
                await send(setup, grace_browser, "GET", "/api/jobs/requests")
            ).text()
        ).not.toContain(held.request_id)
        expect(
            (
                await send(
                    setup,
                    grace_browser,
                    "GET",
                    `/api/jobs/requests/${held.request_id}/review`
                )
            ).status
        ).toBe(403)

        expect(await jobRuns(setup)).toEqual([])
    })

    test("a read-only token on a custom route gets read-only when its role reaches the job's areas, and not-permitted when its role doesn't", async () => {
        const { setup, ada, grace } = await setupWithMember({
            workflows: "read"
        })
        const { archive_files } = areaJobs()
        const app = new Hono<ApiEnvironment>()
            .use(withVariables(() => setup.variables))
            .post(
                "/custom-archive",
                permitted("workflows", "read"),
                async (context) => {
                    const started = await startJob(context.var, {
                        job: archive_files,
                        input: { folder: "finance" },
                        origin: requestOrigin(context.req.url)
                    })
                    return started.ok
                        ? context.json({ run_id: started.data }, 202)
                        : notStarted(context, started.error)
                }
            )
        const post = async (as: As) =>
            await app.request("http://localhost/custom-archive", {
                method: "POST",
                headers: as
            })

        const ada_read: As = await apiToken(setup, ada.browser.cookie ?? "", [
            "read"
        ])
        const grace_read: As = await apiToken(setup, grace.cookie, ["read"])

        // Owner's role has `files: write`, token only has `read` -> `read-only`
        const token_limited = await post(ada_read)
        expect(token_limited.status).toBe(403)
        expect(api_failure.parse(await token_limited.json()).error.reason).toBe(
            "read-only"
        )

        // Member's role lacks `files: write` -> `not-permitted` (even with a
        // read-only token)
        const role_limited = await post(grace_read)
        expect(role_limited.status).toBe(403)
        expect(
            api_failure.parse(await role_limited.json()).error
        ).toMatchObject({
            reason: "not-permitted",
            area: "files",
            level: "write"
        })
        expect(await jobRuns(setup)).toEqual([])
    })
})
