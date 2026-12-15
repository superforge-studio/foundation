import { createHash, randomBytes } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import pg from "pg"

// The smoke test's step for the live stream (source/backend/live/), apart
// from smoke-test.mjs, which runs it: the build's `GET /api/live`, opened
// as a logged-in browser opens it, has to send its first event at once,
// not held back by anything between the route and the socket, hear a
// change said through Postgres, and end as the server stops, which
// smoke-test.mjs's stop then checks, since a stream left open would keep
// the server from closing until Railway killed it.

// How long the stream has to say something
const WITHIN_MS = 5000

/**
 * Opens the live stream on the build at `base`, logged in as the first of
 * the team (the server's start made their rows, from auth/app.ts) with a
 * session written straight to `database_url`, as a login starts one, and
 * checks what it sends. Each problem goes on `problems`. Answers whether
 * the stream has ended, for after the server stops.
 */
export async function openLiveStream(base, database_url, problems) {
    const token = randomBytes(32).toString("base64url")
    const ready = await withDatabase(database_url, async (client) => {
        const user_id = await firstOfTheTeam(client)
        await client.query(
            "insert into auth.sessions (token_hash, user_id, user_agent, expires_at) values ($1, $2, 'smoke test', now() + interval '1 hour')",
            [createHash("sha256").update(token).digest("hex"), user_id]
        )
    })
        .then(() => true)
        .catch((error) => {
            problems.push(`/api/live had no one to log in: ${error.message}`)
            return false
        })
    if (!ready) {
        return () => true
    }

    const response = await fetch(`${base}/api/live`, {
        headers: { cookie: `session=${token}` }
    })
    const type = response.headers.get("content-type") ?? ""
    if (response.status !== 200 || !type.includes("text/event-stream")) {
        problems.push(
            `/api/live answered ${response.status} ${type}, not 200 text/event-stream`
        )
        await response.body?.cancel()
        return () => true
    }
    const reader = response.body
        .pipeThrough(new TextDecoderStream())
        .getReader()
    let said = ""
    let ended = false
    const reading = (async () => {
        while (true) {
            const { value, done } = await reader.read()
            if (done) {
                ended = true
                return
            }
            said += value
        }
    })().catch((error) => {
        console.error("The live stream failed as it was read", { error })
        ended = true
    })

    // Its first event, at once
    if (!(await until(() => said.includes("event: ready")))) {
        problems.push(
            `/api/live sent no ready event within ${WITHIN_MS / 1000} seconds: something holds the stream back`
        )
        return () => ended
    }
    // A change, said through Postgres as `announce` says one
    await withDatabase(database_url, (client) =>
        client.query("select pg_notify('live', $1)", [
            JSON.stringify({ kind: "team", id: null })
        ])
    )
    if (!(await until(() => said.includes("event: change")))) {
        problems.push(
            `/api/live sent no change within ${WITHIN_MS / 1000} seconds of one said through Postgres`
        )
    } else {
        console.info("  ✓ /api/live streams, and hears a change at once")
    }
    // Read to its end as the server stops, without holding up the script
    void reading
    return () => ended
}

// The first active row of the team, once the server's start has made it
async function firstOfTheTeam(client) {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
        const { rows } = await client.query(
            "select id from users where deactivated_at is null order by created_at limit 1"
        )
        if (rows[0] !== undefined) {
            return rows[0].id
        }
        await sleep(250)
    }
    throw new Error("the team wasn't synced within 30 seconds")
}

// Whether `check` comes true within `WITHIN_MS`
async function until(check) {
    const deadline = Date.now() + WITHIN_MS
    while (Date.now() < deadline) {
        if (check()) {
            return true
        }
        await sleep(50)
    }
    return check()
}

async function withDatabase(url, use) {
    const client = new pg.Client({ connectionString: url })
    await client.connect()
    try {
        return await use(client)
    } finally {
        await client.end()
    }
}
