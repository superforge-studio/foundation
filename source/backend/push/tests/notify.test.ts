import { eq } from "drizzle-orm"
import { beforeEach, expect, test, vi } from "vitest"
import { connect } from "@/database"
import { push_subscriptions, sessions, users } from "@/database/schema"
import { testDatabase } from "@/database/tests/support/database"
import { fromNow, now } from "@/database/time"
import { DAY } from "@/utilities/primitives/durations"
import { notify } from "../notify"
import type { PushMessage, PushSender } from "../send"
import { keptPushes } from "./support/kept"

// What the app calls to tell people something: every browser each of them
// turned notifications on in, never anyone else's, forgetting those their
// push service says are gone, and never throwing, whatever goes wrong

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
})

type TestDatabase = Awaited<ReturnType<typeof testDatabase>>

const MESSAGE: PushMessage = {
    title: "New order",
    body: "Ada booked a detail for Friday",
    url: "/admin/orders/1",
    tag: "order-1",
    badge: 3
}

// Someone on the team, with notifications on in each of `browsers`, each
// logged in with a session of its own
async function personWith(
    database: TestDatabase,
    slug: string,
    browsers: readonly string[]
) {
    const [person] = await database
        .insert(users)
        .values({ slug, email: `${slug}@example.com`, name: slug })
        .returning({ id: users.id })
    if (person === undefined) {
        throw new Error(`${slug} wasn't made`)
    }
    for (const browser of browsers) {
        const session_hash = `${browser}-session`
        await database.insert(sessions).values({
            token_hash: session_hash,
            user_id: person.id,
            expires_at: fromNow(30 * DAY)
        })
        await database.insert(push_subscriptions).values({
            endpoint: endpointOf(browser),
            user_id: person.id,
            session_hash,
            p256dh: `${browser}-key`,
            auth: `${browser}-secret`
        })
    }
    return person.id
}

function endpointOf(browser: string) {
    return `https://fcm.googleapis.com/fcm/send/${browser}`
}

async function keptEndpoints(database: TestDatabase) {
    const rows = await database
        .select({ endpoint: push_subscriptions.endpoint })
        .from(push_subscriptions)
    return rows.map((row) => row.endpoint).sort()
}

test("goes to every browser of each person named, and no one else's", async () => {
    const database = await testDatabase()
    const ada = await personWith(database, "ada", ["ada-laptop", "ada-phone"])
    const grace = await personWith(database, "grace", ["grace-phone"])
    await personWith(database, "linus", ["linus-laptop"])
    const pushes = keptPushes()

    const notified = await notify(
        database,
        [ada, grace, ada],
        MESSAGE,
        pushes.send
    )

    expect(notified).toEqual({ sent: 3, gone: 0, failed: 0 })
    expect(pushes.sent.map((each) => each.target.endpoint).sort()).toEqual(
        ["ada-laptop", "ada-phone", "grace-phone"].map(endpointOf)
    )
    expect(pushes.sent[0]?.message).toEqual(MESSAGE)
    expect(
        pushes.sent.find(
            (each) => each.target.endpoint === endpointOf("grace-phone")
        )?.target
    ).toEqual({
        endpoint: endpointOf("grace-phone"),
        p256dh: "grace-phone-key",
        auth: "grace-phone-secret"
    })
})

test("sends nothing to someone taken off the team", async () => {
    const database = await testDatabase()
    const ada = await personWith(database, "ada", ["ada-laptop"])
    await database
        .update(users)
        .set({ deactivated_at: now })
        .where(eq(users.id, ada))
    const pushes = keptPushes()

    expect(await notify(database, [ada], MESSAGE, pushes.send)).toEqual({
        sent: 0,
        gone: 0,
        failed: 0
    })
    expect(pushes.sent).toEqual([])
})

test("with no one to tell, or no browser to tell them in, sends nothing", async () => {
    const database = await testDatabase()
    const ada = await personWith(database, "ada", [])
    const pushes = keptPushes()

    expect(await notify(database, [], MESSAGE, pushes.send)).toEqual({
        sent: 0,
        gone: 0,
        failed: 0
    })
    expect(await notify(database, [ada], MESSAGE, pushes.send)).toEqual({
        sent: 0,
        gone: 0,
        failed: 0
    })
    expect(pushes.sent).toEqual([])
})

test("forgets each browser its push service says is gone, and keeps the rest", async () => {
    const database = await testDatabase()
    const ada = await personWith(database, "ada", [
        "ada-laptop",
        "ada-old-phone",
        "ada-tablet"
    ])
    const pushes = keptPushes({
        gone: [endpointOf("ada-old-phone")],
        failing: [endpointOf("ada-tablet")]
    })

    expect(await notify(database, [ada], MESSAGE, pushes.send)).toEqual({
        sent: 1,
        gone: 1,
        failed: 1
    })
    // One that failed is kept: its push service may take the next
    expect(await keptEndpoints(database)).toEqual(
        ["ada-laptop", "ada-tablet"].map(endpointOf)
    )
})

test("never throws: a push service that throws is one that failed", async () => {
    const database = await testDatabase()
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const ada = await personWith(database, "ada", ["ada-laptop", "ada-phone"])
    const throwing: PushSender = async (target) => {
        if (target.endpoint === endpointOf("ada-phone")) {
            throw new Error("The connection was reset")
        }
        return { ok: true, data: null }
    }

    expect(await notify(database, [ada], MESSAGE, throwing)).toEqual({
        sent: 1,
        gone: 0,
        failed: 1
    })
    expect(error).toHaveBeenCalledWith("A notification wasn't sent", {
        push_service: "fcm.googleapis.com",
        ...MESSAGE,
        error: expect.any(Error)
    })
    // It never logs where the browser takes pushes, which is its secret
    expect(JSON.stringify(error.mock.calls)).not.toContain("ada-phone")
})

test("one that fails says what it said, each link in it cut to its site", async () => {
    const database = await testDatabase()
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const ada = await personWith(database, "ada", ["ada-phone"])
    const throwing: PushSender = async () => {
        throw new Error("The connection was reset")
    }
    const message: PushMessage = {
        ...MESSAGE,
        title: "Maria sent meet.google.com/abc-defg-hij",
        body: "Is this mine? https://files.example.com/s/k3y9 Thanks"
    }
    await notify(database, [ada], message, throwing)
    expect(error).toHaveBeenCalledWith("A notification wasn't sent", {
        push_service: "fcm.googleapis.com",
        ...MESSAGE,
        title: "Maria sent meet.google.com/[link]",
        body: "Is this mine? https://files.example.com/[link] Thanks",
        error: expect.any(Error)
    })
})

test("never throws: a database it can't reach sends nothing, and says so", async () => {
    const database = await testDatabase()
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const ada = await personWith(database, "ada", ["ada-laptop"])
    const url = database.$client.options.connectionString
    if (url === undefined) {
        throw new Error("The test's database has no URL")
    }
    const closed = connect(url, 1)
    await closed.$client.end()
    const pushes = keptPushes()

    expect(await notify(closed, [ada], MESSAGE, pushes.send)).toEqual({
        sent: 0,
        gone: 0,
        failed: 0
    })
    expect(pushes.sent).toEqual([])
    expect(error).toHaveBeenCalledWith("Notifications weren't sent", {
        user_ids: [expect.any(String)],
        ...MESSAGE,
        error: expect.any(Error)
    })
})

test("sends a few at a time, never all at once", async () => {
    const database = await testDatabase()
    const browsers = Array.from({ length: 12 }, (_, index) => `ada-${index}`)
    const ada = await personWith(database, "ada", browsers)
    let sending = 0
    let most = 0
    const slow: PushSender = async () => {
        sending += 1
        most = Math.max(most, sending)
        await new Promise((resolve) => setTimeout(resolve, 5))
        sending -= 1
        return { ok: true, data: null }
    }

    expect(await notify(database, [ada], MESSAGE, slow)).toEqual({
        sent: 12,
        gone: 0,
        failed: 0
    })
    expect(most).toBe(5)
})
