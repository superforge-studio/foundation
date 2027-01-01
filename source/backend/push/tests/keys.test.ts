import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { generateVAPIDKeys, getVapidHeaders } from "web-push"
import { connect } from "@/database"
import { push_keys } from "@/database/schema"
import { testDatabase } from "@/database/tests/support/database"
import { pushKeys, vapidSubject } from "../keys"

// The server's key pair, kept in the database and made the first time it's
// needed, so every server signs with the same one and there's nothing to
// set up

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
})

afterEach(() => {
    vi.unstubAllEnvs()
})

test("makes a pair the first time, and answers the same one after", async () => {
    const database = await testDatabase()

    const first = await pushKeys(database)
    const again = await pushKeys(database)

    expect(again).toEqual(first)
    // A P-256 pair as browsers and web-push take them: a 65-byte public
    // key and a 32-byte private one, in URL-safe base64
    expect(Buffer.from(first.public_key, "base64url")).toHaveLength(65)
    expect(Buffer.from(first.private_key, "base64url")).toHaveLength(32)
    expect(() =>
        getVapidHeaders(
            "https://fcm.googleapis.com",
            "https://example.com",
            first.public_key,
            first.private_key,
            "aes128gcm"
        )
    ).not.toThrow()
    expect(await database.select().from(push_keys)).toHaveLength(1)
})

test("two servers asking at once, the first time, agree on one pair", async () => {
    const database = await testDatabase()
    // A second server: a pool of its own on the same database, as the old
    // and new deployments each have while a deploy goes out
    const url = database.$client.options.connectionString
    if (url === undefined) {
        throw new Error("The test's database has no URL")
    }
    const other = connect(url, 4)
    try {
        const answers = await Promise.all([
            pushKeys(database),
            pushKeys(other),
            pushKeys(database),
            pushKeys(other),
            pushKeys(other)
        ])

        const kept = await database.select().from(push_keys)
        expect(kept).toHaveLength(1)
        for (const answer of answers) {
            expect(answer).toEqual({
                public_key: kept[0]?.public_key,
                private_key: kept[0]?.private_key
            })
        }
    } finally {
        await other.$client.end()
    }
})

test("answers the pair another server kept, never one of its own", async () => {
    const database = await testDatabase()
    const theirs = generateVAPIDKeys()
    await database.insert(push_keys).values({
        name: "vapid",
        public_key: theirs.publicKey,
        private_key: theirs.privateKey
    })

    expect(await pushKeys(database)).toEqual({
        public_key: theirs.publicKey,
        private_key: theirs.privateKey
    })
})

test("signs as the app's own origin, the domain Railway gives it", () => {
    vi.stubEnv("RAILWAY_PUBLIC_DOMAIN", "acme-plumbing.up.railway.app")
    expect(vapidSubject()).toBe("https://acme-plumbing.up.railway.app")

    // Anywhere else, a dev server's or a test's
    vi.stubEnv("RAILWAY_PUBLIC_DOMAIN", "")
    expect(vapidSubject()).toBe("https://localhost")
})
