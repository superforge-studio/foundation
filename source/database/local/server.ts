import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync
} from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import pg from "pg"
import {
    binaries,
    giveTo,
    majorOf,
    type Owner,
    required,
    run,
    serverOwner
} from "./binaries.ts"
import { startIdleWatch } from "./idle.ts"
import {
    LOCAL_DATABASE,
    localDatabaseUrl,
    localDirectory,
    portFile
} from "./index.ts"
import { clearLeftovers, isOutOfSemaphores, isOutOfSlots } from "./leftovers.ts"
import { LOCK, locked } from "./lock.ts"
import { noteServerIn } from "./noted.ts"
import {
    clearSemaphores,
    clearSemaphoresOf,
    listSemaphores
} from "./semaphores.ts"
import { sayStarted, sayStopped, wasStopped } from "./stopped.ts"

/**
 * Starts this checkout's Postgres (index.ts) and runs the commands the
 * `database:*` scripts in package.json name:
 *
 *   start           start it, if it isn't running, making it the first time
 *   stop            stop it, keeping its data
 *   revive          start it again for a dev server, unless it was stopped on purpose (hold.ts)
 *   url             start it, then print the app's database's URL
 *   migrate         start it, then apply the branch's migrations to the app's database
 *   sql "<query>"   start it, then run one query on the app's database, read-only by default
 *   reset           delete its data, then start it and migrate: an empty database
 *   semaphores      list the semaphores Postgres servers hold on this Mac, and what clearing them would remove
 *
 * `pnpm dev` and the tests' global setup start it themselves. It runs in
 * the background once started, like a database in Docker would, and keeps
 * running after the command that started it ends, until nothing has been
 * connected to it for half an hour (idle.ts), `pnpm database:stop`, or the
 * machine restarts. Each start, stop and reset waits its turn (lock.ts), so
 * two processes never start it at once, or one while another deletes it.
 *
 * Node runs this file from source, stripping its types, so it imports only
 * packages and files beside it, named with their extension.
 */

// How it runs, passed each time it starts, so a change here takes effect
// the next time it does (after `pnpm database:stop`)
const SETTINGS = [
    // Only this machine reaches it, and only over TCP, so checkouts' servers
    // never meet over a socket file
    "-c listen_addresses=127.0.0.1",
    "-c unix_socket_directories=''",
    // As many as Railway's allows (../index.ts), which a run's tests in
    // parallel use plenty of
    "-c max_connections=500",
    // At most a hundred files open in each of its processes, where
    // Postgres's default is a thousand: 500 connections at a thousand are
    // more than a Mac lets all its processes open at once (`kern.maxfiles`),
    // and past that every process on it fails. The tables are a few hundred
    // files, and the tests and the migrations run no slower.
    "-c max_files_per_process=100",
    // Each test's database is a copy of a whole one, and cloning its files
    // on a Mac takes two thirds of the time copying them does, and far less
    // at its worst: with the disk busy, one copy took five seconds, a
    // third of what a test has. On Linux cloning is no quicker, and not
    // every disk can.
    ...(process.platform === "darwin" ? ["-c file_copy_method=clone"] : []),
    // Its data is the seed and the tests' copies, all made again in
    // seconds, so it gives up surviving a crash of the machine for speed (a
    // crash may leave it to `pnpm database:reset`). On Linux, as in CI and
    // a cloud agent, each test's dropped database otherwise waits on the
    // disk, long enough for hooks to time out. On a Mac it makes no
    // difference.
    "-c fsync=off",
    "-c synchronous_commit=off",
    "-c full_page_writes=off"
]

/**
 * Starts this checkout's Postgres if it isn't running, making it the first
 * time, makes the app's database on it if it isn't there, and gives it its
 * idle watch if it hasn't one.
 */
export async function startLocalServer() {
    await locked(localDirectory(), start)
}

async function start() {
    const directory = localDirectory()
    const data = join(directory, "data")
    const owner = serverOwner()
    const tools = binaries(directory, owner)

    // Data from another major version of Postgres, after an update moved
    // the binaries on, can't start: it's only the seed and the tests'
    // copies, so it's made again rather than left to `database:reset`
    const version_file = join(data, "PG_VERSION")
    if (existsSync(version_file)) {
        const kept = readFileSync(version_file, "utf8").trim()
        const binaries_major = majorOf(tools, owner)
        if (kept !== binaries_major && !isRunning(data, tools, owner)) {
            console.info(
                `This checkout's Postgres data is from Postgres ${kept}, and its binaries are ${binaries_major}: making it again`
            )
            rmSync(data, { recursive: true, force: true })
        }
    }
    if (!existsSync(version_file)) {
        initialize(directory, data, tools, owner)
    }

    if (isRunning(data, tools, owner)) {
        rememberRunningPort(data)
    } else {
        clearLeftovers(data)
        clearSemaphores(data)
        const port = await portToUse()
        const started = run(
            tools.pg_ctl,
            [
                "start",
                `--pgdata=${data}`,
                `--log=${join(directory, "server.log")}`,
                "--wait",
                "--timeout=60",
                `--options=-p ${port} ${SETTINGS.join(" ")}`
            ],
            owner
        )
        // Another process may have started it at the same moment
        if (!started.ok && !isRunning(data, tools, owner)) {
            const log = logTail(directory)
            throw new Error(
                `This checkout's Postgres didn't start: ${whyNot(log) ?? started.output}\n${log}`
            )
        }
    }

    sayStarted(directory)
    noteServerIn(data)
    await makeAppDatabase()

    // A server that's been running without one gets its watch too.
    // Without it, it only runs longer than it needs to, so that doesn't stop
    // the start.
    try {
        await startIdleWatch(
            localDatabaseUrl("postgres"),
            data,
            join(directory, "server.log")
        )
    } catch (error) {
        console.error("This checkout's Postgres has no idle watch", { error })
    }
}

// What a Mac ran out of, when that's why it didn't start
function whyNot(log: string) {
    if (isOutOfSlots(log)) {
        return "every shared memory slot on this machine is taken, one by each Postgres that's running (a Mac has 32). Run `pnpm database:stop` in a checkout that's done with its own, then try again."
    } else if (isOutOfSemaphores(log)) {
        return "every semaphore on this machine is taken, about 600 by each Postgres that's running or was killed. `node source/database/local/server.ts semaphores` says which. Run `pnpm database:stop` in a checkout that's done with its own, or restart the Mac, which clears them all, then try again."
    } else {
        return undefined
    }
}

/**
 * Starts this checkout's Postgres again for a dev server that lost it
 * (hold.ts), and answers whether it's running: not when it was stopped on
 * purpose, even while this waited for its turn. It only starts the data
 * there is: with none, or another version's, the branch's migrations would
 * be missing, which `pnpm dev` applies.
 */
export async function reviveLocalServer() {
    const directory = localDirectory()
    return await locked(directory, async () => {
        const data = join(directory, "data")
        if (wasStopped(directory)) {
            return false
        } else if (!hasUsableData(data)) {
            throw new Error(
                "This checkout's Postgres has no data this version of it can start on: run `pnpm dev` again, which makes it"
            )
        } else {
            await start()
            return true
        }
    })
}

function hasUsableData(data: string) {
    const owner = serverOwner()
    const version_file = join(data, "PG_VERSION")
    return (
        existsSync(version_file) &&
        readFileSync(version_file, "utf8").trim() ===
            majorOf(binaries(localDirectory(), owner), owner)
    )
}

/** Stops this checkout's Postgres, if it's running, keeping its data. */
export async function stopLocalServer() {
    // Nothing to stop, nor a folder to make, where it has never started
    if (existsSync(localDirectory())) {
        await locked(localDirectory(), stop)
    }
}

function stop() {
    const directory = localDirectory()
    const data = join(directory, "data")
    const owner = serverOwner()
    const tools = binaries(directory, owner)
    // Even when it isn't running: a dev server may be about to start it
    sayStopped(directory)
    if (isRunning(data, tools, owner)) {
        const stopped = run(
            tools.pg_ctl,
            ["stop", `--pgdata=${data}`, "--mode=fast", "--wait"],
            owner
        )
        if (!stopped.ok) {
            sayStarted(directory)
            throw new Error(
                `This checkout's Postgres didn't stop: ${stopped.output}`
            )
        }
    }
}

/**
 * Deletes this checkout's Postgres's data, then starts it empty. It keeps
 * its port, so a dev server that's running finds it again.
 */
export async function resetLocalServer() {
    const directory = localDirectory()
    await locked(directory, async () => {
        stop()
        for (const name of readdirSync(directory)) {
            if (name !== LOCK && join(directory, name) !== portFile()) {
                rmSync(join(directory, name), { recursive: true, force: true })
            }
        }
        await start()
    })
}

/** Applies the branch's migrations to the app's database on it. */
export async function migrateLocalDatabase() {
    await startLocalServer()
    // Imported here, so `start` and `url` don't load Drizzle, nor DBOS,
    // which it migrates too, and which is slow to load
    const { migrateDatabase } = await import("../migrate.ts")
    return await migrateDatabase(localDatabaseUrl())
}

// Makes the server's data, in a folder of its own that's then renamed into
// place, so a server only ever starts on a whole one, and two processes
// making it at once don't meet
function initialize(
    directory: string,
    data: string,
    tools: ReturnType<typeof binaries>,
    owner: Owner
) {
    mkdirSync(directory, { recursive: true })
    giveTo(directory, owner)
    const staging = mkdtempSync(join(directory, "initdb-"))
    giveTo(staging, owner)
    required(
        run(
            tools.initdb,
            [
                `--pgdata=${staging}`,
                "--username=postgres",
                "--auth=trust",
                "--encoding=UTF8",
                // Sorting text as production's en_US.utf8 does, through
                // the ICU the binaries carry, the same on a Mac and on
                // Linux, which may not have that locale
                "--locale-provider=icu",
                "--icu-locale=en-US",
                "--locale=C",
                "--no-instructions"
            ],
            owner
        )
    )
    if (existsSync(join(data, "PG_VERSION"))) {
        // Another process made it first
        rmSync(staging, { recursive: true, force: true })
    } else {
        renameSync(staging, data)
    }
}

function isRunning(
    data: string,
    tools: ReturnType<typeof binaries>,
    owner: Owner
) {
    return run(tools.pg_ctl, ["status", `--pgdata=${data}`], owner).ok
}

// The port a running server listens on is the fourth line of its
// postmaster.pid, which is the one to remember if the file says otherwise
function rememberRunningPort(data: string) {
    const lines = readFileSync(join(data, "postmaster.pid"), "utf8").split("\n")
    const port = lines[3]?.trim()
    if (port !== undefined && port !== "" && savedPort() !== Number(port)) {
        writeFileSync(portFile(), `${port}\n`)
    }
}

// The port it listened on last, kept while it's free, so a URL saved
// somewhere keeps working, or one the system says is free
async function portToUse() {
    const saved = savedPort()
    if (saved !== undefined && (await isFree(saved))) {
        return saved
    } else {
        const port = await freePort()
        writeFileSync(portFile(), `${port}\n`)
        return port
    }
}

function savedPort() {
    if (!existsSync(portFile())) {
        return undefined
    } else {
        const port = Number(readFileSync(portFile(), "utf8").trim())
        return Number.isInteger(port) && port > 0 ? port : undefined
    }
}

function isFree(port: number) {
    return new Promise<boolean>((resolve) => {
        const server = createServer()
        server.once("error", () => resolve(false))
        server.listen(port, "127.0.0.1", () => {
            server.close(() => resolve(true))
        })
    })
}

function freePort() {
    return new Promise<number>((resolve, reject) => {
        const server = createServer()
        server.once("error", reject)
        server.listen(0, "127.0.0.1", () => {
            const address = server.address()
            if (address === null || typeof address === "string") {
                server.close(() => reject(new Error("No free port")))
            } else {
                server.close(() => resolve(address.port))
            }
        })
    })
}

// The app's database, which initdb doesn't make
async function makeAppDatabase() {
    const client = new pg.Client({
        connectionString: localDatabaseUrl("postgres")
    })
    await client.connect()
    try {
        const { rowCount } = await client.query(
            "select 1 from pg_database where datname = $1",
            [LOCAL_DATABASE]
        )
        if (rowCount === 0) {
            await client.query(`create database "${LOCAL_DATABASE}"`)
        }
    } finally {
        await client.end()
    }
}

function logTail(directory: string) {
    const log = join(directory, "server.log")
    if (!existsSync(log)) {
        return ""
    } else {
        return readFileSync(log, "utf8").split("\n").slice(-20).join("\n")
    }
}

// Run as a script, not imported
if (fileURLToPath(import.meta.url) === process.argv[1]) {
    const [command, query, ...more] = process.argv.slice(2)
    try {
        switch (command) {
            case "start": {
                await startLocalServer()
                console.info("This checkout's Postgres is running", {
                    url: localDatabaseUrl()
                })
                break
            }
            case "stop": {
                await stopLocalServer()
                console.info("This checkout's Postgres has stopped")
                break
            }
            case "revive": {
                const running = await reviveLocalServer()
                console.info("This checkout's Postgres was asked back", {
                    running
                })
                break
            }
            case "url": {
                // Only the URL, for `$(…)`
                await startLocalServer()
                process.stdout.write(`${localDatabaseUrl()}\n`)
                break
            }
            case "migrate": {
                const { applied, total } = await migrateLocalDatabase()
                console.info("Migrations applied", { applied, total })
                break
            }
            case "sql": {
                if (query === undefined || query === "") {
                    throw new Error('Usage: pnpm database:sql "<query>"')
                }
                await startLocalServer()
                await readOnly(query)
                break
            }
            case "reset": {
                await resetLocalServer()
                const { total } = await migrateLocalDatabase()
                console.info("This checkout's Postgres is empty again", {
                    migrations: total
                })
                break
            }
            case "semaphores": {
                semaphores(query, more)
                break
            }
            default: {
                throw new Error(
                    "Usage: node source/database/local/server.ts [start | stop | revive | url | migrate | sql | reset | semaphores]"
                )
            }
        }
    } catch (error) {
        console.error("This checkout's Postgres failed", { error })
        process.exit(1)
    }
}

// Lists them, or clears the ones the named servers left. A start clears them
// all without being asked, so this is for looking first, or a few at a time.
function semaphores(command: string | undefined, processes: string[]) {
    const creators = processes.map(Number)
    if (process.platform !== "darwin") {
        throw new Error("Only a Mac runs out of semaphores this way")
    } else if (command === undefined) {
        listSemaphores(process.cwd())
    } else if (
        command === "clear" &&
        creators.length > 0 &&
        creators.every((creator) => Number.isInteger(creator) && creator > 0)
    ) {
        clearSemaphoresOf(process.cwd(), creators)
    } else {
        throw new Error(
            "Usage: node source/database/local/server.ts semaphores [clear <process number>...]"
        )
    }
}

// One query on the app's database, in a session that's read-only by
// default (a query that turns that off can still write), and its rows
async function readOnly(query: string) {
    const client = new pg.Client({
        connectionString: localDatabaseUrl(),
        options: "-c default_transaction_read_only=on"
    })
    await client.connect()
    try {
        const { rows, rowCount } = await client.query(query)
        if (rows.length === 0) {
            console.info("No rows", { count: rowCount })
        } else {
            console.table(rows)
        }
    } finally {
        await client.end()
    }
}
