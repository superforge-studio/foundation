import { spawn } from "node:child_process"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import pg from "pg"
import type { Plugin } from "vite"
import { dataDirectoryOf, readPostmaster } from "./idle.ts"
import { localDirectory } from "./index.ts"
import { wasStopped } from "./stopped.ts"

// How long the dev server waits before each start of a Postgres that died,
// which is also how many it makes: one that can't start is left after the
// last. Being up for `STEADY_AFTER` earns them all back.
const WAITS = [0, 1000, 2000, 4000, 8000]
const STEADY_AFTER = 60 * 1000

// How often it looks for one it has left down, which someone may start
const LOOK_EVERY = 3000

// The longest a request waits for Postgres to be back
const REQUESTS_WAIT = 15 * 1000

/**
 * A Vite plugin that holds one connection to this checkout's Postgres for
 * as long as the dev server runs, so the server's idle watch (idle.ts)
 * never stops it under one, and starts it again when that connection is
 * lost: Postgres runs in the background, started by whatever needed it
 * first, and is killed with an agent's session that did, while `pnpm dev`
 * runs on in another terminal. Requests that come meanwhile wait for it.
 * One stopped on purpose stays stopped (stopped.ts). Only a dev server has
 * any of this: a build never runs it.
 */
export function holdLocalDatabase(): Plugin {
    return {
        name: "app:hold-local-database",
        apply: "serve",
        configureServer(server) {
            // In middleware mode there's no dev server of its own to hold it
            // for
            if (server.httpServer === null) {
                return
            }
            const directory = localDirectory()
            const held = keepUp({
                connect: connector(join(directory, "data")),
                start: revive,
                wasStopped: () => wasStopped(directory),
                pause: async (milliseconds, signal) => {
                    await sleep(milliseconds, undefined, { signal })
                }
            })
            server.middlewares.use((_request, _response, next) => {
                const back = held.back()
                if (back === null) {
                    next()
                } else {
                    back.then(() => next())
                }
            })
            server.httpServer.once("close", held.close)
        }
    }
}

/** A connection to it: when it's lost, however that was, and its end. */
export type Connection = { lost: Promise<void>; end: () => Promise<void> }

/** What keeping it up is done with, which a test stands in for. */
export type Parts = {
    /** Connects to it, or throws when it isn't running */
    connect: () => Promise<Connection>
    /** Starts it, or throws when it can't */
    start: () => Promise<void>
    /** Whether it was stopped on purpose */
    wasStopped: () => boolean
    /** Waits, or throws once the signal says the dev server has closed */
    pause: (milliseconds: number, signal: AbortSignal) => Promise<void>
}

/**
 * Holds a connection to Postgres until `close`, starting it again each time
 * the connection is lost, unless it was stopped on purpose or won't start.
 * Then it only looks for whether something else has started it, and holds
 * that. `back` is what a request waits for, or null when there's nothing to.
 */
export function keepUp({ connect, start, wasStopped, pause }: Parts) {
    const closing = new AbortController()
    let connection: Connection | null = null
    let waiting: { back: Promise<void>; go: () => void } | null = null

    function letRequestsWait() {
        let go = () => {}
        const back = new Promise<void>((resolve) => {
            go = resolve
        })
        const longest = setTimeout(letRequestsGo, REQUESTS_WAIT)
        waiting = {
            back,
            go: () => {
                clearTimeout(longest)
                go()
            }
        }
    }

    function letRequestsGo() {
        waiting?.go()
        waiting = null
    }

    async function keep() {
        // Starts since it was last up for a while, why the last one failed,
        // and whether it's been left down
        let starts = 0
        let failure: unknown = null
        let left = false
        for (;;) {
            try {
                connection = await connect()
            } catch (error) {
                // Expected of one that didn't start, or that's left down
                if (!left && failure === null) {
                    console.warn(
                        "The dev server couldn't connect to this checkout's Postgres",
                        { error }
                    )
                }
            }
            if (closing.signal.aborted) {
                await connection?.end()
                return
            }

            if (connection !== null) {
                if (left || starts > 0) {
                    console.info(
                        "This checkout's Postgres is back, and the dev server carries on"
                    )
                }
                if (left) {
                    left = false
                    starts = 0
                }
                letRequestsGo()
                const up_at = Date.now()
                await connection.lost
                connection = null
                if (closing.signal.aborted) {
                    return
                }
                if (Date.now() - up_at >= STEADY_AFTER) {
                    starts = 0
                }
                letRequestsWait()
            }

            const wait = WAITS[starts]
            if (!left && wasStopped()) {
                left = true
                console.info(
                    "This checkout's Postgres was stopped on purpose, so the dev server leaves it. It carries on once `node source/database/local/server.ts start` starts it, or anything else does"
                )
            } else if (!left && wait === undefined) {
                left = true
                console.error(
                    "This checkout's Postgres won't start, so the dev server has stopped trying. It carries on once `node source/database/local/server.ts start` works",
                    { tries: starts, error: failure }
                )
            }

            if (left || wait === undefined) {
                letRequestsGo()
                await pause(LOOK_EVERY, closing.signal)
            } else {
                console.warn(
                    "This checkout's Postgres isn't running, so the dev server is starting it",
                    { try: starts + 1, of: WAITS.length }
                )
                await pause(wait, closing.signal)
                starts += 1
                try {
                    await start()
                    failure = null
                } catch (error) {
                    failure = error
                    console.warn("This checkout's Postgres didn't start", {
                        why: reasonOf(error)
                    })
                }
            }
        }
    }

    const kept = keep().catch((error: unknown) => {
        letRequestsGo()
        // A pause ends this way as the dev server closes
        if (!closing.signal.aborted) {
            console.error(
                "The dev server has stopped looking after this checkout's Postgres",
                { error }
            )
        }
    })

    return {
        back: () => waiting?.back ?? null,
        /** Lets go of it, and starts nothing more. */
        close: async () => {
            closing.abort()
            letRequestsGo()
            await connection?.end()
            await kept
        }
    }
}

// Why a start failed, in a line: what it printed ends with Postgres's log,
// which is said once, when there are no more tries
function reasonOf(error: unknown) {
    const said = error instanceof Error ? error.message : String(error)
    return /Error: (.+)/.exec(said)?.[1] ?? said.split("\n")[0]
}

// Connects to the server whose data folder is `data`, by the port it says
// it's on
function connector(data: string) {
    let first_port: number | undefined
    return async (): Promise<Connection> => {
        const server = readPostmaster(data)
        const client = new pg.Client({
            host: "127.0.0.1",
            port: server.port,
            user: "postgres",
            database: "postgres",
            application_name: "app dev server",
            connectionTimeoutMillis: 5000
        })
        // Postgres often says why, and then the connection breaks
        let why: string | undefined
        client.on("error", (error) => {
            why ??= error.message
        })
        const lost = new Promise<void>((resolve) => {
            client.once("end", () => {
                if (why !== undefined) {
                    console.warn(
                        "The dev server lost its connection to this checkout's Postgres",
                        { why }
                    )
                }
                resolve()
            })
        })
        const end = async () => {
            await client.end().catch((error: unknown) => {
                console.error(
                    "The dev server's connection to this checkout's Postgres didn't close",
                    { error }
                )
            })
        }
        await client.connect()
        if ((await dataDirectoryOf(client)) !== server.data) {
            await end()
            throw new Error(
                `The server on port ${server.port} isn't this checkout's Postgres`
            )
        }

        // It keeps its port while that's free. The app's own connections go
        // to the one it had.
        first_port ??= server.port
        if (server.port !== first_port) {
            console.error(
                "This checkout's Postgres is on another port now, so run `pnpm dev` again",
                { port: server.port, before: first_port }
            )
        }
        return { lost, end }
    }
}

// Starts it again in a process of its own, since starting it holds up
// whatever does, and a dev server closed meanwhile would leave it half
// done: with no idle watch, it would run on for good
function revive() {
    return new Promise<void>((resolve, reject) => {
        const child = spawn(
            process.execPath,
            [
                "--disable-warning=ExperimentalWarning",
                fileURLToPath(new URL("./server.ts", import.meta.url)),
                "revive"
            ],
            // Detached, so Ctrl+C in the dev server's terminal isn't its too
            { detached: true, stdio: ["ignore", "ignore", "pipe"] }
        )
        let said = ""
        child.stderr.on("data", (chunk) => {
            said += String(chunk)
        })
        child.once("error", reject)
        child.once("close", (code) => {
            if (code === 0) {
                // Like the shared memory slots it cleared (leftovers.ts)
                if (said !== "") {
                    console.warn(said.trim())
                }
                resolve()
            } else {
                reject(new Error(said.trim()))
            }
        })
    })
}
