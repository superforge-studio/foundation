#!/usr/bin/env node
// smoke-test.mjs — the production build, run the way Railway runs it, before
// any of it ships: `pnpm smoke-test` after `pnpm build`, and the last step of
// `pnpm check`'s `code` part (check.sh). The tests try the code; this tries
// what a deploy does with it, which they can't see. First, before any of it
// runs, that the build reads no value before it's set as its files load
// (./check-load-order.mjs), then:
//
//   1. `pnpm database:migrate`, Railway's pre-deploy command, on a new,
//      empty database of its own on this checkout's Postgres
//   2. the server (source/node.ts), started with .railway/railway.ts's
//      `start`, which has to be package.json's, as Railway runs it, not
//      through pnpm, on a free port, with DATABASE_URL
//   3. /api/health, which Railway's healthcheck waits on, answers 200
//   4. every prerendered page answers 200, the build's hashed files, /api
//      and the admin, drawn on request, answer with the cache headers
//      source/node.ts promises, a path that isn't a page answers 404, and
//      a POST to a page 405, every answer has its security headers, and
//      pages' heads credit the Superforge
//      template the site was built on (source/utilities/template.ts)
//   5. its workflows launched: DBOS registers the app's queues in its own
//      tables once it has (source/backend/workflows/engine.ts)
//   6. with no INFRA_SECRET_KEY, login answers 503, never the stand-in a
//      dev server logs in with (@superforge/infra's chooseInfra)
//   7. the live stream (/api/live, source/backend/live/), opened as a
//      logged-in browser opens it, sends its first event at once, hears a
//      change said through Postgres, and ends as the server stops
//      (./smoke-test-live.mjs)
//   8. its traces reach a collector, as they reach Railway's once tracing
//      is on (source/tracing.ts): its requests named for their routes,
//      with their queries inside them, sent as it stops on SIGTERM, sent
//      to it alone as Railway sends it, and exits 0, which Railway reads
//      as a clean stop rather than a crash
//
// So a value the build leaves `undefined`, a start script that
// crashes, a migration that won't apply from empty, a page the server
// can't find, a broken cache header, workflows that
// never start, a build that would show login codes on the page, a live
// stream held back or left open, tracing
// that sees nothing or a server that can't stop cleanly fails here, not in
// the deploy. It drops its database
// whatever happens.
import { execFileSync, spawn } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { createServer as createHttpServer } from "node:http"
import { createServer } from "node:net"
import { join, relative } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import pg from "pg"
import { earlyReads } from "./check-load-order.mjs"
import { refuseHere } from "./local-limit.ts"
import { openLiveStream } from "./smoke-test-live.mjs"

const NODE = [process.execPath, "--disable-warning=ExperimentalWarning"]
const BUILD = "output/client"
const SERVER_BUILD = "output/server"

// Before it starts anything, on a computer someone is working on
await refuseHere("the smoke test")

// This checkout's Postgres, started if it isn't running, and a database of
// this run's own on it
const app_url = execFileSync(
    NODE[0],
    [...NODE.slice(1), "source/database/local/server.ts", "url"],
    { encoding: "utf8" }
).trim()
const name = `smoke_test_${process.pid}`
const server_url = new URL(app_url)
server_url.pathname = "/postgres"
const database_url = new URL(app_url)
database_url.pathname = `/${name}`

const problems = []
let server
let server_exit

// How Railway starts the server: .railway/railway.ts's `start`, which it
// runs itself, so the server is the container's first process and gets its
// SIGTERM. It has to be package.json's `start`, which `pnpm preview` runs.
const START = /^\s*start: "([^"]+)",?$/m.exec(
    readFileSync(".railway/railway.ts", "utf8")
)?.[1]
const PACKAGE_START = JSON.parse(readFileSync("package.json", "utf8")).scripts
    ?.start

// Railway's collector, as the server finds it once tracing is on: an OTLP
// receiver at the address and with the header Railway's variables give
// (source/tracing.ts), keeping what each export sends
const COLLECTOR_HEADER = "x-smoke-test-collector"
const exports = []
const collector = createHttpServer((request, response) => {
    const chunks = []
    request.on("data", (chunk) => chunks.push(chunk))
    request.on("end", () => {
        exports.push({
            path: request.url,
            type: request.headers["content-type"],
            header: request.headers[COLLECTOR_HEADER],
            body: Buffer.concat(chunks)
        })
        response.writeHead(200, { "Content-Type": "application/x-protobuf" })
        response.end()
    })
})

try {
    // Before anything runs, what the build reads too early as it loads
    const early = earlyReads(SERVER_BUILD)
    for (const each of early) {
        problems.push(
            `${each}: workbench/commit-and-deploy.md, "When the build reads a value too early"`
        )
    }
    if (early.length === 0) {
        console.info("  ✓ the build sets every value before it's read")
    }

    await onServer(`create database "${name}"`)

    // 1. The pre-deploy migrations, as Railway runs them
    execFileSync("pnpm", ["--silent", "database:migrate"], {
        env: { ...process.env, DATABASE_URL: database_url.href },
        stdio: "inherit"
    })

    // 2. The server, as Railway starts it, traced, as Railway sets it up
    if (START === undefined) {
        throw new Error(".railway/railway.ts has no `start` to run")
    }
    if (START !== PACKAGE_START) {
        problems.push(
            `.railway/railway.ts's start (${START}) isn't package.json's (${PACKAGE_START})`
        )
    }
    const [command, ...start_arguments] = START.split(/\s+/)
    const port = await freePort()
    const collector_port = await freePort()
    await new Promise((resolve) =>
        collector.listen(collector_port, "127.0.0.1", resolve)
    )
    server = spawn(command, start_arguments, {
        env: {
            ...process.env,
            DATABASE_URL: database_url.href,
            PORT: String(port),
            // None, whatever the shell has, for step 6
            INFRA_SECRET_KEY: "",
            // Railway's tracing variables, for step 8
            OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${collector_port}`,
            OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
            OTEL_EXPORTER_OTLP_HEADERS: `${COLLECTOR_HEADER}=1`,
            OTEL_SERVICE_NAME: "smoke-test",
            OTEL_TRACES_EXPORTER: "otlp"
        },
        stdio: ["ignore", "inherit", "inherit"],
        detached: true
    })
    server_exit = new Promise((resolve) =>
        server.once("exit", (code, signal) => resolve({ code, signal }))
    )
    const base = `http://127.0.0.1:${port}`

    // 3. The healthcheck, which Railway waits on before sending traffic
    await waitForHealth(base)

    // 4. What the server answers
    for (const page of prerenderedPages()) {
        await expectAnswer(base, page, 200, "s-maxage=")
    }
    const asset = readdirSync(join(BUILD, "assets")).find((file) =>
        file.endsWith(".js")
    )
    if (asset === undefined) {
        problems.push(`The build has no JavaScript in ${BUILD}/assets`)
    } else {
        await expectAnswer(base, `/assets/${asset}`, 200, "immutable")
    }
    await expectAnswer(base, "/api/health", 200, "no-store")
    // The admin, which isn't prerendered: drawn on request, for the
    // browser to fill in, and never kept by the CDN
    await expectAnswer(base, "/admin", 200, "no-store")
    await expectAnswer(base, "/no-page-here", 404, "no-store")
    // Installable, with the team's notifications: the manifest, from the
    // app's settings (source/utilities/manifest.ts), its icons, and the
    // service worker, which no cache keeps (public/service-worker.js)
    await expectManifest(base)
    await expectAnswer(base, "/service-worker.js", 200, "no-cache")
    for (const icon of [
        "/icon-192.png",
        "/icon-512.png",
        "/apple-touch-icon.png"
    ]) {
        await expectAnswer(base, icon, 200, "s-maxage=")
    }
    // Superforge's credit, in a prerendered page's source and in one drawn
    // on request (source/utilities/template.ts)
    await expectCredit(base, "/")
    await expectCredit(base, "/admin")
    // The line that closes a page to a test link, in both too
    await expectClosable(base, "/")
    await expectClosable(base, "/admin")
    // A page sent a POST, like a webhook given the site's address, is
    // refused, not drawn and answered 200 (source/server.ts)
    await expectPostRefused(base, "/")
    // The security headers, on a prerendered page, a page drawn on
    // request, a built file and the API (source/node.ts)
    for (const path of ["/", "/admin", "/api/health"]) {
        await expectSecurityHeaders(base, path)
    }
    if (asset !== undefined) {
        await expectSecurityHeaders(base, `/assets/${asset}`)
    }

    // 5. The workflows, which launch once the server is listening
    await waitForWorkflows()

    // 6. Login, which a build without INFRA_SECRET_KEY refuses, rather
    //    than falling back to the dev server's stand-in, which shows the
    //    code on the page (@superforge/infra's chooseInfra)
    await expectLoginDown(base)

    // 7. The live stream, open as a browser keeps it, streamed at once and
    //    ended as the server stops (./smoke-test-live.mjs)
    const live_ended = await openLiveStream(base, database_url.href, problems)

    // 8. The traces, which the server sends its collector in batches, and
    //    the last of as it stops: stopped here as Railway stops it, which
    //    ends the live stream first
    await stopServer()
    if (!live_ended()) {
        problems.push("/api/live was still open after the server stopped")
    }
    expectTraces()
} catch (error) {
    problems.push(error instanceof Error ? error.message : String(error))
} finally {
    await stopServer()
    collector.close()
    await onServer(`drop database if exists "${name}" with (force)`)
}

if (problems.length > 0) {
    console.error("\nThe production server, as Railway runs it, failed:")
    for (const problem of problems) {
        console.error(`  ✗ ${problem}`)
    }
    process.exit(1)
} else {
    console.info(
        "\nThe production server migrated, started, passed its healthcheck and served every page"
    )
}

// Stops the server as Railway stops a deployment it replaces: SIGTERM to
// the process it started, alone, never its group, which would reach a
// child that doesn't pass the signal on, like the shell pnpm runs a script
// in, and hide that the server never got it. Then waits for it to exit 0,
// once it has sent its last spans: Railway reads any other exit as a
// crash. Whatever's left of its group is killed after 20 seconds.
async function stopServer() {
    if (server?.pid === undefined || !groupRunning(server.pid)) {
        return
    }
    try {
        process.kill(server.pid, "SIGTERM")
    } catch (error) {
        console.error("The server had already stopped", { error })
        return
    }
    // Unreferenced, so once the server has stopped, what's left of the 20
    // seconds doesn't hold this process open
    const exit = await Promise.race([
        server_exit,
        sleep(20_000, null, { ref: false })
    ])
    if (exit === null) {
        problems.push("The server didn't stop within 20 seconds of SIGTERM")
    } else if (exit.code !== 0) {
        problems.push(
            `The server exited ${exit.code ?? exit.signal} on SIGTERM, where Railway expects 0`
        )
    }
    if (groupRunning(server.pid)) {
        try {
            process.kill(-server.pid, "SIGKILL")
        } catch (error) {
            console.error("The server stopped as it was killed", { error })
        }
    }
}

// Whether any process in a group is still running, without signaling it:
// signal 0 only checks. Every process in the group is this script's own, so
// the EPERM macOS answers means only exited ones are left, not yet reaped.
function groupRunning(group) {
    try {
        process.kill(-group, 0)
        return true
    } catch (error) {
        if (error.code === "ESRCH" || error.code === "EPERM") {
            return false
        } else {
            throw error
        }
    }
}

// What the collector was sent: OTLP over HTTP, as protobuf, with Railway's
// header, holding a request named for its route by its app
// (utilities/tracing.ts), with a query of the database inside a request,
// which only an instrumentation that hooked `pg` as the build imports it
// makes. Protobuf keeps each string as its bytes, so the names are found
// in what was sent as they are.
function expectTraces() {
    const sent = exports.filter((each) => each.path === "/v1/traces")
    const body = Buffer.concat(sent.map((each) => each.body))
    if (sent.length === 0) {
        problems.push("The server sent its collector no traces")
        return
    }
    const wrong = sent.find(
        (each) => each.type !== "application/x-protobuf" || each.header !== "1"
    )
    if (wrong !== undefined) {
        problems.push(
            `The server sent traces as ${wrong.type}, with ${COLLECTOR_HEADER} ${wrong.header}, not as protobuf with Railway's header`
        )
    }
    const missing = ["smoke-test", "GET /api/health", "pg.query"].filter(
        (expected) => !body.includes(expected)
    )
    if (missing.length > 0) {
        for (const expected of missing) {
            problems.push(`The server's traces have no "${expected}"`)
        }
    } else {
        console.info(
            `  ✓ the server's traces reached the collector (${sent.length} exports, ${body.length} bytes)`
        )
    }
}

// Runs one statement on the server's own database, for what can't run
// inside the database it changes
async function onServer(statement) {
    const client = new pg.Client({ connectionString: server_url.href })
    await client.connect()
    try {
        await client.query(statement)
    } finally {
        await client.end()
    }
}

// Every page the build prerendered, by its path: output/client/x/index.html
// is /x
function prerenderedPages() {
    const pages = []
    const walk = (folder) => {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
            const path = join(folder, entry.name)
            if (entry.isDirectory() && entry.name !== "assets") {
                walk(path)
            } else if (entry.name === "index.html") {
                // A thrown component can leave a 200 page with the
                // right head and only a failed React boundary for a body.
                if (readFileSync(path, "utf8").includes("<!--$!-->")) {
                    problems.push(`${path} failed to render on the server`)
                }
                const page = relative(BUILD, folder)
                pages.push(page === "" ? "/" : `/${page}`)
            }
        }
    }
    walk(BUILD)
    if (pages.length === 0) {
        throw new Error(
            `No prerendered pages in ${BUILD}: run pnpm build first`
        )
    }
    return pages
}

async function waitForHealth(base) {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
        if (server.exitCode !== null || server.signalCode !== null) {
            throw new Error("The server exited before its healthcheck passed")
        }
        const response = await fetch(`${base}/api/health`).catch(() => null)
        if (response?.ok) {
            return
        }
        await sleep(250)
    }
    throw new Error("/api/health didn't answer 200 within 30 seconds")
}

// Whether DBOS has launched in the server: it registers the app's queues as
// it does, so its `queues` table has them
async function waitForWorkflows() {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
        const client = new pg.Client({ connectionString: database_url.href })
        await client.connect()
        try {
            const { rows } = await client.query(
                "select count(*)::int as queues from dbos.queues"
            )
            if (rows[0].queues > 0) {
                console.info(
                    `  ✓ the workflows launched (${rows[0].queues} queues)`
                )
                return
            }
        } finally {
            await client.end()
        }
        await sleep(250)
    }
    throw new Error("The workflows didn't launch within 30 seconds")
}

// A login checked on a build with no secret key: refused as unavailable.
// It's the code's check, which asks Infra whoever's asking: starting one
// asks Infra only for an address on the team, which a copy's own list
// has, not this script
async function expectLoginDown(base) {
    const response = await fetch(`${base}/api/auth/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            email: "smoke-test@example.com",
            code: "000000"
        })
    })
    const body = await response.json().catch(() => null)
    if (response.status !== 503 || body?.error?.reason !== "unavailable") {
        problems.push(
            `POST /api/auth/verify without INFRA_SECRET_KEY answered ${response.status} ${JSON.stringify(body)}, not 503 unavailable`
        )
    } else {
        console.info("  ✓ POST /api/auth/verify 503, with no secret key")
    }
}

async function expectPostRefused(base, path) {
    const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}"
    })
    if (response.status !== 405) {
        problems.push(`POST ${path} answered ${response.status}, not 405`)
    } else {
        console.info(`  ✓ POST ${path} 405`)
    }
}

// The web app manifest, named, opening on the admin, with its icons,
// which the edge keeps an hour
async function expectManifest(base) {
    const response = await fetch(`${base}/manifest.webmanifest`)
    const type = response.headers.get("content-type") ?? ""
    const manifest = response.ok ? await response.json() : null
    if (!type.startsWith("application/manifest+json")) {
        problems.push(
            `/manifest.webmanifest answered ${response.status} as "${type}", not a manifest`
        )
    } else if (
        typeof manifest?.name !== "string" ||
        manifest.start_url !== "/admin" ||
        manifest.icons?.length !== 2
    ) {
        problems.push(
            "/manifest.webmanifest has no name, doesn't open on the admin, or hasn't its two icons"
        )
    } else {
        await expectAnswer(base, "/manifest.webmanifest", 200, "s-maxage=")
    }
}

// A page whose head names the Superforge template the site was built on,
// which source/utilities/template.ts asks every page to keep
async function expectCredit(base, path) {
    const html = await fetch(`${base}${path}`).then((response) =>
        response.text()
    )
    const credit = html.match(
        /<meta name="generator" content="(Superforge[^"]*)"/
    )
    if (credit === null) {
        problems.push(
            `${path} has no <meta name="generator"> naming Superforge in its head, which the template's license asks every site built on it to keep (LICENSE, source/utilities/template.ts)`
        )
    } else {
        console.info(`  ✓ ${path} credits ${credit[1]}`)
    }
}

// A page whose head can close it to a team's test link before its scripts
// load, and does so before its body
// (CLOSE_UNTIL_MARKED, source/frontend/visitors/exclude.ts)
async function expectClosable(base, path) {
    const html = await fetch(`${base}${path}`).then((response) =>
        response.text()
    )
    const head = html.slice(0, html.indexOf("<body"))
    if (/<script>[^<]*tracking_exclude[^<]*\.inert = true/.test(head)) {
        console.info(`  ✓ ${path} can be closed to a test link`)
    } else {
        problems.push(
            `${path} has no CLOSE_UNTIL_MARKED in its head, so a test link's page can be pressed before its browser is marked (source/frontend/routes/__root.tsx)`
        )
    }
}

// An answer with the headers source/node.ts puts on every one
async function expectSecurityHeaders(base, path) {
    const response = await fetch(`${base}${path}`)
    const expected = {
        "content-security-policy": "frame-ancestors 'none'",
        "x-frame-options": "DENY",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin"
    }
    const wrong = Object.entries(expected).filter(
        ([name, value]) => response.headers.get(name) !== value
    )
    if (wrong.length > 0) {
        problems.push(
            `${path} is missing ${wrong.map(([name]) => name).join(", ")}`
        )
    } else {
        console.info(`  ✓ ${path} has its security headers`)
    }
}

async function expectAnswer(base, path, status, cache_control) {
    const response = await fetch(`${base}${path}`)
    const header = response.headers.get("cache-control") ?? ""
    if (response.status !== status) {
        problems.push(`${path} answered ${response.status}, not ${status}`)
    } else if (!header.includes(cache_control)) {
        problems.push(
            `${path} sent Cache-Control "${header}", without "${cache_control}"`
        )
    } else {
        console.info(`  ✓ ${path} ${status} (${header})`)
    }
}

function freePort() {
    return new Promise((resolve, reject) => {
        const probe = createServer()
        probe.once("error", reject)
        probe.listen(0, "127.0.0.1", () => {
            const address = probe.address()
            probe.close(() => resolve(address.port))
        })
    })
}
