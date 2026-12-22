import { beforeEach, expect, test, vi } from "vitest"
import { z } from "zod"
import { ACCESS } from "@/backend/auth/app"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { api_failure } from "@/utilities/schemas/failures"
import { defineWorkflow } from "../define"
import { WORKFLOWS } from "../index"
import { onlyPeopleRetry } from "../runs"

// The workflows' runs, through the whole API, on workflows recorded rather
// than run (tests/support/recorded.ts): only a role that may read the
// workflows sees them, and only a stopped run runs again. Reading them from DBOS itself is
// engine.test.ts's.

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
})

test("the runs are listed only to a role that may read the workflows", async () => {
    const api = await testApi({
        access: {
            team: [],
            roles: { ...ACCESS.roles, member: { team: "read" } }
        }
    })
    const member = await logInAs(api, "maria@example.com", "member")
    const owner = await logInAs(api, "ada@example.com")
    api.runs.set("queued-run", {
        id: "queued-run",
        workflow: "tell-team-of-new-member",
        title: "Tell the team about maria@example.com",
        status: "queued",
        input: "{}",
        error: null,
        created_at: new Date().toISOString(),
        completed_at: null,
        output: null,
        steps: []
    })

    const refused = await api.client.api.workflows.runs.$get(
        {},
        { headers: { cookie: member.cookie } }
    )
    expect(refused.status).toBe(403)

    const listed = await api.client.api.workflows.runs.$get(
        {},
        { headers: { cookie: owner.cookie } }
    )
    expect(listed.status).toBe(200)
    if (listed.status === 200) {
        const { runs } = await listed.json()
        expect(runs.map((run) => run.title)).toEqual([
            "Tell the team about maria@example.com"
        ])
    }
})

test("a failed run runs again; one that didn't fail, or isn't there, doesn't", async () => {
    const api = await testApi()
    const owner = await logInAs(api, "ada@example.com")
    const headers = { headers: { cookie: owner.cookie } }
    api.runs.set("failed-run", {
        id: "failed-run",
        workflow: "tell-team-of-new-member",
        title: "Tell the team about olu@example.com",
        status: "failed",
        input: "{}",
        error: "Infra didn't answer",
        created_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
        output: null,
        steps: [
            {
                number: 0,
                name: "read-user",
                status: "done",
                output: "{}",
                error: null,
                started_at: null,
                completed_at: null
            },
            {
                number: 1,
                name: "find-team",
                status: "failed",
                output: null,
                error: "Infra didn't answer",
                started_at: null,
                completed_at: null
            }
        ]
    })

    const found = await api.client.api.workflows.runs[":id"].$get(
        { param: { id: "failed-run" } },
        headers
    )
    expect(found.status).toBe(200)
    if (found.status === 200) {
        expect((await found.json()).run.steps).toHaveLength(2)
    }

    const retried = await api.client.api.workflows.runs[":id"].retry.$post(
        { param: { id: "failed-run" } },
        headers
    )
    expect(retried.status).toBe(200)
    expect(api.retried).toEqual(["failed-run"])

    const again = await api.client.api.workflows.runs[":id"].retry.$post(
        { param: { id: "failed-run" } },
        headers
    )
    expect(again.status).toBe(409)
    expect(api_failure.parse(await again.json()).error.reason).toBe(
        "not-stopped"
    )

    const missing = await api.client.api.workflows.runs[":id"].$get(
        { param: { id: "no-such-run" } },
        headers
    )
    expect(missing.status).toBe(404)
})

test("a long run's page has its first steps, its last and every failure, and the rest a page at a time", async () => {
    const api = await testApi()
    const owner = await logInAs(api, "ada@example.com")
    const headers = { headers: { cookie: owner.cookie } }
    // An import's run: a step a record, the thirty-first of which failed and
    // was tried again
    api.runs.set("long-run", {
        id: "long-run",
        workflow: "tell-team-of-new-member",
        title: "Import everyone",
        status: "running",
        input: "{}",
        error: null,
        created_at: new Date().toISOString(),
        completed_at: null,
        output: null,
        steps: Array.from({ length: 60 }, (_, index) => ({
            number: index,
            name: `contact-${index}`,
            status: index === 30 ? ("failed" as const) : ("done" as const),
            output: index === 30 ? null : `{ "contacts": 1 }`,
            error: index === 30 ? "HighLevel didn't answer" : null,
            started_at: null,
            completed_at: null
        }))
    })

    const found = await api.client.api.workflows.runs[":id"].$get(
        { param: { id: "long-run" } },
        headers
    )
    expect(found.status).toBe(200)
    if (found.status === 200) {
        const { run } = await found.json()
        expect(run.step_count).toBe(60)
        expect(run.steps.map((step) => step.index)).toEqual([
            0,
            1,
            2,
            30,
            ...Array.from({ length: 20 }, (_, offset) => 40 + offset)
        ])
        expect(run.steps[3]?.error).toBe("HighLevel didn't answer")
    }

    // The last ones first, then the page before each, to the first
    const last = await api.client.api.workflows.runs[":id"].steps.$get(
        { param: { id: "long-run" }, query: { limit: "5" } },
        headers
    )
    expect(last.status).toBe(200)
    if (last.status === 200) {
        const page = await last.json()
        expect(page.steps.map((step) => step.index)).toEqual([
            55, 56, 57, 58, 59
        ])
        expect(page.next_before).toBe(55)
    }
    const first = await api.client.api.workflows.runs[":id"].steps.$get(
        { param: { id: "long-run" }, query: { before: "3" } },
        headers
    )
    expect(first.status).toBe(200)
    if (first.status === 200) {
        const page = await first.json()
        expect(page.steps.map((step) => step.name)).toEqual([
            "contact-0",
            "contact-1",
            "contact-2"
        ])
        expect(page.next_before).toBeNull()
    }

    // A page too large is refused, and a run that isn't there is 404
    const huge = await api.client.api.workflows.runs[":id"].steps.$get(
        { param: { id: "long-run" }, query: { limit: "5000" } },
        headers
    )
    expect(huge.status).toBe(400)
    const missing = await api.client.api.workflows.runs[":id"].steps.$get(
        { param: { id: "no-such-run" }, query: {} },
        headers
    )
    expect(missing.status).toBe(404)
})

test("the runs are listed by status, a page at a time, each run once", async () => {
    const api = await testApi()
    const owner = await logInAs(api, "ada@example.com")
    const headers = { headers: { cookie: owner.cookie } }
    // Seven old failures, five of them made together, under far more runs
    // that went fine since
    const add = (id: string, status: "failed" | "succeeded", made: number) =>
        api.runs.set(id, {
            id,
            workflow: "tell-team-of-new-member",
            title: id,
            status,
            input: "{}",
            error: status === "failed" ? "It broke" : null,
            created_at: new Date(made).toISOString(),
            completed_at: new Date(made).toISOString(),
            output: null,
            steps: []
        })
    const start = Date.UTC(2026, 0, 1)
    for (let each = 0; each < 7; each++) {
        add(`failed-${each}`, "failed", each < 5 ? start : start + each)
    }
    for (let each = 0; each < 150; each++) {
        add(`fine-${each}`, "succeeded", start + 1000 + each)
    }

    // The latest page has none of them, and says there's more
    const latest = await api.client.api.workflows.runs.$get({}, headers)
    expect(latest.status).toBe(200)
    if (latest.status === 200) {
        const page = await latest.json()
        expect(page.runs).toHaveLength(100)
        expect(page.runs.every((run) => run.status === "succeeded")).toBe(true)
        expect(page.next_before).not.toBeNull()
    }

    // By status, every one of them, a page at a time
    const pages: string[][] = []
    let before: string | undefined
    do {
        const listed = await api.client.api.workflows.runs.$get(
            { query: { status: "failed", limit: "3", before } },
            headers
        )
        expect(listed.status).toBe(200)
        if (listed.status !== 200) {
            break
        }
        const page = await listed.json()
        pages.push(page.runs.map((run) => run.id))
        before = page.next_before ?? undefined
    } while (before !== undefined && pages.length < 10)
    expect(pages).toEqual([
        ["failed-6", "failed-5", "failed-4"],
        ["failed-3", "failed-2", "failed-1"],
        ["failed-0"]
    ])

    // A status there are none of is an empty list with no page after it
    const none = await api.client.api.workflows.runs.$get(
        { query: { status: "canceled" } },
        headers
    )
    expect(await none.json()).toEqual({ runs: [], next_before: null })

    // What isn't a status, a page's place or a page's size is refused
    for (const query of [
        "status=broken",
        "before=yesterday",
        "before=99999999999999999-run",
        "limit=5000"
    ]) {
        const refused = await api.api.request(
            `http://localhost/api/workflows/runs?${query}`,
            headers
        )
        expect(refused.status, query).toBe(400)
    }
})

test("a run only a person may run again isn't run for a token", async () => {
    // Texts a customer when its input says so
    const textCustomer = defineWorkflow({
        name: "test-text-customer",
        input: z.object({ channel: z.enum(["text", "log"]) }),
        only_people_retry: ({ channel }) => channel === "text",
        run: async () => null
    })
    WORKFLOWS.push(textCustomer)
    try {
        const api = await testApi()
        const owner = await logInAs(api, "ada@example.com")
        const made = await api.client.api.account.tokens.$post(
            { json: { name: "Script", scopes: ["read", "act"] } },
            { headers: { cookie: owner.cookie } }
        )
        if (made.status !== 200) {
            throw new Error(`The token wasn't made: ${made.status}`)
        }
        const { token } = await made.json()
        const failed = (id: string, input: unknown) =>
            api.runs.set(id, {
                id,
                workflow: textCustomer.name,
                title: id,
                status: "failed",
                input: JSON.stringify(input),
                error: "The provider didn't answer",
                created_at: new Date().toISOString(),
                completed_at: new Date().toISOString(),
                output: null,
                steps: []
            })
        failed("texts", { channel: "text" })
        failed("logs", { channel: "log" })
        const retry = (id: string, headers: Record<string, string>) =>
            api.client.api.workflows.runs[":id"].retry.$post(
                { param: { id } },
                { headers }
            )

        const refused = await retry("texts", {
            authorization: `Bearer ${token}`
        })
        expect(refused.status).toBe(403)
        expect(api_failure.parse(await refused.json()).error.reason).toBe(
            "browser-only"
        )
        expect(api.retried).toEqual([])

        const allowed = await retry("logs", {
            authorization: `Bearer ${token}`
        })
        expect(allowed.status).toBe(200)
        const by_hand = await retry("texts", { cookie: owner.cookie })
        expect(by_hand.status).toBe(200)
        expect(api.retried).toEqual(["logs", "texts"])
    } finally {
        WORKFLOWS.pop()
    }
})

test("a run whose input no longer fits is a person's, when its workflow asks", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const input = z.object({ id: z.string() })
    const run = async () => null
    const asks = defineWorkflow({
        name: "test-asks",
        input,
        only_people_retry: () => false,
        run
    })
    const never_asks = defineWorkflow({ name: "test-never-asks", input, run })
    const workflows = [asks, never_asks]
    const people = (workflow: string, stored: string) =>
        onlyPeopleRetry({ workflow, input: stored }, workflows)
    expect(people("test-asks", '{ "id": "1" }')).toBe(false)
    expect(people("test-asks", '{ "old": 1 }')).toBe(true)
    expect(people("test-asks", "[object Object]")).toBe(true)
    expect(people("test-never-asks", '{ "old": 1 }')).toBe(false)
    expect(people("test-gone", "{}")).toBe(false)
})
