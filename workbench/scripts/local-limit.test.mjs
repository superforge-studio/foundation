// The local limit's own tests (local-limit.ts): CI's static checks run
// them, and `node --test workbench/scripts/local-limit.test.mjs` runs them
// alone. Each slot here is on a free port of the test's own, so they never
// wait for, or hold up, a real one.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import {
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync
} from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { GUIDE, isLimited, isOverloaded, takeSlot } from "./local-limit.ts"

const SCRIPT = fileURLToPath(new URL("./local-limit.ts", import.meta.url))
const VITEST = fileURLToPath(
    new URL("../../node_modules/vitest/vitest.mjs", import.meta.url)
)
const NODE = [process.execPath, "--disable-warning=ExperimentalWarning"]

const running = new Set()
after(() => {
    for (const child of running) {
        child.kill("SIGKILL")
    }
})

// Starts Node with what it says kept, and `said` waiting for some of it
function start(args, env = process.env) {
    const child = spawn(NODE[0], [...NODE.slice(1), ...args], { env })
    running.add(child)
    let output = ""
    const ended = once(child, "close").then(([code, signal]) => {
        running.delete(child)
        return { code, signal, output }
    })
    for (const stream of [child.stdout, child.stderr]) {
        stream.on("data", (chunk) => {
            output += String(chunk)
            child.emit("said")
        })
    }
    const said = async (text) => {
        while (!output.includes(text)) {
            await once(child, "said")
        }
    }
    return { child, ended, said }
}

// A process that takes a slot, as a test run or a type check does, says
// "started" once it may go, and runs until it's killed
function runner(ports, wait = 30_000) {
    return start([
        "--input-type=module",
        "--eval",
        `import { takeSlot } from ${JSON.stringify(pathToFileURL(SCRIPT))}
         const slot = await takeSlot(${JSON.stringify(ports)}, ${wait})
         console.log("started " + (slot === null ? "without a slot" : "in a slot"))
         setInterval(() => {}, 1000)`
    ])
}

// Listens on a free port, answering whoever connects with `greeting`
async function listener(greeting) {
    const server = createServer((socket) => socket.end(greeting))
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    return { server, port: server.address().port }
}

async function freePorts() {
    const servers = [await listener(""), await listener("")]
    for (const { server } of servers) {
        server.close()
    }
    return servers.map(({ port }) => port)
}

test("limits a Mac or Windows, and never GitHub, Railway or any Linux", () => {
    assert.equal(isLimited("darwin", {}, false), true)
    assert.equal(isLimited("win32", {}, false), true)
    // Which agents often write before a command
    assert.equal(isLimited("darwin", { CI: "true" }, false), true)

    assert.equal(isLimited("darwin", { GITHUB_ACTIONS: "true" }, false), false)
    assert.equal(isLimited("darwin", {}, true), false)
    for (const env of [
        {},
        { CI: "true" },
        { GITHUB_ACTIONS: "true" },
        { RAILWAY_ENVIRONMENT_NAME: "production" }
    ]) {
        assert.equal(isLimited("linux", env, false), false)
    }
    assert.equal(isLimited("freebsd", {}, false), false)
})

test("calls it overloaded over twice the cores, and not when it can't tell", () => {
    assert.equal(isOverloaded(107, 18), true)
    assert.equal(isOverloaded(36.1, 18), true)
    assert.equal(isOverloaded(36, 18), false)
    // Windows, and a sandbox that hides the cores
    assert.equal(isOverloaded(0, 8), false)
    assert.equal(isOverloaded(5, 0), false)
})

test("a third waits, and goes once a slot's holder is killed", async () => {
    const ports = await freePorts()
    const first = runner(ports)
    const second = runner(ports)
    await first.said("started in a slot")
    await second.said("started in a slot")

    const third = runner(ports)
    await third.said("Waiting up to 30 seconds for one to finish.")
    first.child.kill("SIGKILL")
    await third.said("started in a slot")
})

test("a third is refused once it has waited, saying what to read", async () => {
    const ports = await freePorts()
    const holders = [runner(ports), runner(ports)]
    for (const { said } of holders) {
        await said("started in a slot")
    }

    const { code, output } = await runner(ports, 1000).ended
    assert.equal(code, 1)
    // Asking who holds a slot leaves its holder running
    for (const { child } of holders) {
        assert.equal(child.exitCode ?? child.signalCode, null)
    }
    assert.match(
        output,
        /Don't run this here: two tests or type checks are already running on this computer, and neither finished in 1 seconds\.\nPush, and let GitHub check it\. Read /
    )
    assert.ok(output.includes(`Read ${GUIDE.file}, "${GUIDE.heading}".`))
})

test("a refused test run fails in a terminal, watching or not", async () => {
    const folder = mkdtempSync(join(tmpdir(), "local-limit-"))
    try {
        // Vitest writes as it does in a terminal, and loads this file twice,
        // the second time for the project with a plugin of its own
        writeFileSync(
            join(folder, "vitest.config.mjs"),
            `import { limitTests } from ${JSON.stringify(SCRIPT)}
             export default {
                 plugins: [limitTests(true)],
                 test: {
                     reporters: [["default", { isTTY: true }]],
                     projects: [
                         { extends: true, test: { name: "first" } },
                         { extends: true, test: { name: "second" }, plugins: [{ name: "its-own" }] }
                     ]
                 }
             }`
        )
        writeFileSync(join(folder, "one.test.mjs"), "")
        writeFileSync(join(folder, "two.test.mjs"), "")
        for (const mode of ["run", "watch"]) {
            const { code, output } = await start([
                VITEST,
                mode,
                "--root",
                folder
            ]).ended
            assert.equal(code, 1)
            // By one reporter, so a file that may run takes one slot
            assert.equal(output.split("it would run 2 test files").length, 2)
        }
    } finally {
        rmSync(folder, { recursive: true })
    }
})

test("the guide has the section every refusal names", () => {
    const guide = readFileSync(
        new URL(`../../${GUIDE.file}`, import.meta.url),
        "utf8"
    )
    assert.ok(guide.split(/\r?\n/).includes(`## ${GUIDE.heading}`))
})

test("goes without a slot when something else has the ports", async () => {
    const others = [await listener("HTTP/1.1 400\r\n\r\n"), await listener("")]
    const ports = others.map(({ port }) => port)
    assert.equal(await takeSlot(ports, 0), null)
    for (const { server } of others) {
        server.close()
    }
})

test("a type check ends as its compiler does, and stops it when stopped", async () => {
    const folder = mkdtempSync(join(tmpdir(), "local-limit-"))
    // As on GitHub, so it takes no real slot
    const env = { ...process.env, GITHUB_ACTIONS: "true" }
    try {
        const compiler = join(folder, "compiler.mjs")
        writeFileSync(
            compiler,
            `console.log("compiler " + process.pid)
             console.error("with " + process.argv.slice(2))
             if (process.argv[2] === "--fails") process.exit(2)
             setInterval(() => {}, 1000)`
        )
        // A checkout can be reached through a link
        const linked = join(folder, "linked.ts")
        symlinkSync(SCRIPT, linked)
        for (const script of [SCRIPT, linked]) {
            const failing = start(
                [script, "typecheck", compiler, "--fails"],
                env
            )
            const { code, output } = await failing.ended
            assert.equal(code, 2)
            assert.match(output, /compiler \d+\n/)
            assert.match(output, /with --fails\n/)
        }

        const stopped = start([SCRIPT, "typecheck", compiler, "--watch"], env)
        await stopped.said("with --watch")
        stopped.child.kill("SIGTERM")
        const { signal, output } = await stopped.ended
        assert.equal(signal, "SIGTERM")
        const pid = Number(/compiler (\d+)/.exec(output)?.[1])
        assert.throws(() => process.kill(pid, 0), { code: "ESRCH" })
    } finally {
        rmSync(folder, { recursive: true })
    }
})
