import { sql } from "drizzle-orm"
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { connect, type Database } from "@/database"
import { testDatabase } from "@/database/tests/support/database"
import { api_failure } from "@/utilities/schemas/failures"
import { announce, LIVE_CHANNEL } from "../announce"
import type { Heard } from "../listener"
import { gathered } from "../routes"
import { testLive } from "./support/listener"

// The app's changes, said through Postgres and heard by every process
// (announce.ts, listener.ts), and streamed to a browser (routes.ts)

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
})

// A listener on a test database, and what its one subscriber hears
async function listening(database: Database) {
    const listener = testLive(database)
    const heard: Heard[] = []
    const unsubscribe = await listener.subscribe((each) => heard.push(each))
    return { listener, heard, unsubscribe }
}

// A moment for a change that isn't coming to arrive anyway
function settle() {
    return new Promise((resolve) => setTimeout(resolve, 150))
}

describe("a change", () => {
    test("is heard by every subscriber, until it unsubscribes", async () => {
        const database = await testDatabase()
        const { heard, unsubscribe } = await listening(database)

        await announce(database, { kind: "team", id: "a" })
        await announce(database, { kind: "team" })
        await vi.waitFor(() =>
            expect(heard).toEqual([
                { kind: "team", id: "a" },
                { kind: "team", id: null }
            ])
        )

        unsubscribe()
        await announce(database, { kind: "team", id: "b" })
        await settle()
        expect(heard).toHaveLength(2)
    })

    test("in a transaction is heard once it commits, and never if it rolls back", async () => {
        const database = await testDatabase()
        const { heard } = await listening(database)

        await database
            .transaction(async (transaction) => {
                await announce(transaction, { kind: "team", id: "undone" })
                throw new Error("Rolled back")
            })
            .catch(() => null)
        let committed: () => void = () => {}
        const later = new Promise<void>((resolve) => {
            committed = resolve
        })
        const writing = database.transaction(async (transaction) => {
            await announce(transaction, { kind: "team", id: "kept" })
            await later
        })
        await settle()
        expect(heard).toEqual([])

        committed()
        await writing
        await vi.waitFor(() =>
            expect(heard).toEqual([{ kind: "team", id: "kept" }])
        )
    })

    test("that isn't one is refused before it reaches Postgres, and never throws", async () => {
        const warned = vi.spyOn(console, "warn").mockImplementation(() => {})
        const database = await testDatabase()
        const { heard } = await listening(database)

        // Inside a transaction, which a failed NOTIFY would fail
        await database.transaction(async (transaction) => {
            await announce(transaction, { kind: "team", id: "x".repeat(201) })
            await transaction.execute(sql`select 1`)
        })
        await settle()

        expect(heard).toEqual([])
        expect(warned).toHaveBeenCalledWith(
            "A live change wasn't announced, since it isn't one",
            expect.anything()
        )
    })

    test("on a database that's gone is logged, not thrown", async () => {
        const warned = vi.spyOn(console, "warn").mockImplementation(() => {})
        // A database where nothing listens
        const database = connect("postgres://127.0.0.1:1/nowhere", 1)
        onTestFinished(() => database.$client.end())

        await announce(database, { kind: "team" })

        expect(warned).toHaveBeenCalledWith(
            "A live change wasn't announced",
            expect.anything()
        )
    })
})

describe("the listener", () => {
    test("says something unheard was missed, for what isn't a change", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const database = await testDatabase()
        const { heard } = await listening(database)

        // Like a kind a newer deployment says
        await database.execute(
            sql`select pg_notify(${LIVE_CHANNEL}, ${JSON.stringify({ kind: "newer", id: null })})`
        )

        await vi.waitFor(() => expect(heard).toEqual(["missed"]))
    })

    test("listens again when its connection is lost, saying changes were missed", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const database = await testDatabase()
        const { heard } = await listening(database)

        await database.execute(
            sql`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'app live' and datname = current_database()`
        )
        await vi.waitFor(() => expect(heard).toEqual(["missed"]), {
            timeout: 5000
        })

        await announce(database, { kind: "team", id: "after" })
        await vi.waitFor(() =>
            expect(heard).toEqual(["missed", { kind: "team", id: "after" }])
        )
    })

    test("tells every subscriber it's closing, and a later one at once", async () => {
        const database = await testDatabase()
        const { listener, heard } = await listening(database)

        await listener.close()
        expect(heard).toEqual(["closing"])
        expect(listener.stopped).toBe(true)

        const later: Heard[] = []
        await listener.subscribe((each) => later.push(each))
        expect(later).toEqual(["closing"])
    })
})

type Event = { event: string | null; data: string | null; retry: string | null }

// The events of a stream as they come, comments left out
async function* events(response: Response): AsyncGenerator<Event> {
    if (response.body === null) {
        throw new Error("The stream has no body")
    }
    const reader = response.body
        .pipeThrough(new TextDecoderStream())
        .getReader()
    let buffer = ""
    while (true) {
        const { value, done } = await reader.read()
        if (done) {
            return
        }
        buffer += value
        let end = buffer.indexOf("\n\n")
        while (end !== -1) {
            const frame = buffer.slice(0, end)
            buffer = buffer.slice(end + 2)
            const lines = frame.split("\n")
            const field = (name: string) =>
                lines
                    .find((line) => line.startsWith(`${name}: `))
                    ?.slice(name.length + 2) ?? null
            if (!frame.startsWith(":")) {
                yield {
                    event: field("event"),
                    data: field("data"),
                    retry: field("retry")
                }
            }
            end = buffer.indexOf("\n\n")
        }
    }
}

async function next(stream: AsyncGenerator<Event>) {
    const { value, done } = await stream.next()
    if (done) {
        throw new Error("The stream ended")
    }
    return value
}

// The live stream as a browser opens it, ended when the test finishes
async function open(
    api: Awaited<ReturnType<typeof testApi>>,
    headers: Record<string, string>
) {
    const abort = new AbortController()
    onTestFinished(() => abort.abort())
    const response = await api.api.request("http://localhost/api/live", {
        headers,
        signal: abort.signal
    })
    return { response, events: events(response) }
}

async function reasonOf(response: Response) {
    return api_failure.parse(await response.json()).error.reason
}

describe("GET /api/live", () => {
    test("streams each change to a browser logged in, as it's saved", async () => {
        const api = await testApi()
        const { cookie } = await logInAs(api, "ada@example.com", "member")
        const { response, events } = await open(api, { cookie })

        expect(response.status).toBe(200)
        expect(response.headers.get("Content-Type")).toContain(
            "text/event-stream"
        )
        expect(response.headers.get("Cache-Control")).toBe("no-store")
        const ready = await next(events)
        expect(ready).toEqual({ event: "ready", data: "{}", retry: "1000" })

        await announce(api.database, { kind: "team", id: "someone" })
        const changed = await next(events)
        expect(changed.event).toBe("change")
        expect(JSON.parse(changed.data ?? "")).toEqual({
            changes: [{ kind: "team", id: "someone" }]
        })
    })

    test("includes someone logging in, which Settings' Team shows", async () => {
        const api = await testApi()
        const { cookie } = await logInAs(api, "ada@example.com")
        const { events } = await open(api, { cookie })
        expect((await next(events)).event).toBe("ready")

        const grace = await logInAs(api, "grace@example.com")

        expect(JSON.parse((await next(events)).data ?? "")).toEqual({
            changes: [{ kind: "team", id: grace.id }]
        })
    })

    test("ends as the process stops listening", async () => {
        const api = await testApi()
        const { cookie } = await logInAs(api, "ada@example.com")
        const { events } = await open(api, { cookie })
        expect((await next(events)).event).toBe("ready")

        await api.variables.live.close()

        expect((await events.next()).done).toBe(true)
        const { response } = await open(api, { cookie })
        expect(response.status).toBe(503)
        expect(await reasonOf(response)).toBe("stopping")
    })

    test("is a browser's alone: nobody logged out, and no token", async () => {
        const api = await testApi()
        const logged_out = await open(api, {})
        expect(logged_out.response.status).toBe(401)

        const { cookie } = await logInAs(api, "ada@example.com")
        const made = await api.client.api.account.tokens.$post(
            { json: { name: "Script", scopes: ["read", "act"] } },
            { headers: { cookie } }
        )
        if (made.status !== 200) {
            throw new Error("The test's token wasn't made")
        }
        const { token } = await made.json()
        const { response } = await open(api, {
            Authorization: `Bearer ${token}`
        })
        expect(response.status).toBe(403)
        expect(await reasonOf(response)).toBe("browser-only")
    })
})

describe("an event", () => {
    test("lists each change once, in the order first heard", () => {
        expect(
            gathered([
                { kind: "team", id: "a" },
                { kind: "team", id: null },
                { kind: "team", id: "a" },
                "missed"
            ])
        ).toEqual([
            { kind: "team", id: "a" },
            { kind: "team", id: null }
        ])
    })

    test("past a hundred changes, says each kind once, as a whole", () => {
        const many = Array.from({ length: 101 }, (_, at) => ({
            kind: "team" as const,
            id: `${at}`
        }))
        expect(gathered(many)).toEqual([{ kind: "team", id: null }])
        expect(gathered(many.slice(1))).toHaveLength(100)
    })
})
