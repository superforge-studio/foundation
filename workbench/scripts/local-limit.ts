import { spawn } from "node:child_process"
import { existsSync, realpathSync } from "node:fs"
import { connect, createServer, type Server } from "node:net"
import { cpus, loadavg, userInfo } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import type { Plugin } from "vite"
import type { Reporter } from "vitest/node"

/**
 * Keeps tests, type checks and builds from overloading the computer someone
 * is working on, where agents often run side by side
 * (workbench/commit-and-deploy.md, "What runs on your own computer"):
 *
 *   - a test run of more than one file doesn't start (vitest.config.ts)
 *   - nor does any test while the computer is overloaded
 *   - tests and type checks share two slots, across every app on it
 *   - the full check, the build, the smoke test and the upgrade test never
 *     start: GitHub runs them
 *
 * Only a Mac or Windows is ever limited, and never GitHub's own. Railway
 * builds on Linux, so nothing here can stop a deploy, whatever variables it
 * has. Anything this can't tell, like a load it can't read or a port it
 * can't use, lets the command run.
 *
 * Node runs this file from source, and Vite and Vitest load it with their
 * configuration, so it imports only Node's own modules:
 *
 *   local-limit.ts typecheck <compiler> [arguments]   type check, in a slot
 *   local-limit.ts refuse "<what>"                    refuse it, if limited
 */

/** What a refusal sends its reader to, which local-limit.test.mjs checks. */
export const GUIDE = {
    file: "workbench/commit-and-deploy.md",
    heading: "What runs on your own computer"
}

// The two slots: ports on 127.0.0.1, each held by whatever listens on it.
// The system gives a port to one process at a time, and takes it back when
// that process ends, however it ends, so no slot is ever left behind. Every
// app with this file shares them, each on a version of its own: never change
// the ports or the greeting. They're below the ports any system hands out by
// itself.
export const SLOTS = [21821, 21822]
const GREETING = "superforge local limit\n"

// How long a third waits for a slot, and then for both holders to say
// they're this. Agents' commands are often cut off at two minutes.
const WAIT = 45 * 1000
const LOOK_EVERY = 500
const ANSWER_WITHIN = 5 * 1000

// An empty file a person makes to turn this off on their own computer, in
// the home folder the system says is theirs, whatever `HOME` says
const OFF = ".superforge-local-limit-off"

/**
 * Whether this computer is limited. `CI` isn't the sign of GitHub, since
 * agents often write `CI=true` before a command.
 */
export function isLimited(
    platform: string = process.platform,
    env: NodeJS.ProcessEnv = process.env,
    is_off = isOff()
) {
    const is_someones = platform === "darwin" || platform === "win32"
    return is_someones && !env.GITHUB_ACTIONS && !is_off
}

function isOff() {
    try {
        return existsSync(join(userInfo().homedir, OFF))
    } catch {
        // No home folder to look in
        return false
    }
}

/**
 * Whether the last minute's load is over twice the cores. Windows always
 * says 0, and no cores means they can't be read.
 */
export function isOverloaded(load: number, cores: number) {
    return cores > 0 && load > cores * 2
}

/** Says why it won't run here and where to read more, and ends in failure. */
async function refuse(why: string): Promise<never> {
    const message = `
Don't run this here: ${why}
Push, and let GitHub check it. Read ${GUIDE.file}, "${GUIDE.heading}".
`
    // In a terminal, Vitest replaces `write` with its own, which only calls a
    // callback it's given third. Should another never call it, this still
    // fails a second later.
    await Promise.race([
        new Promise((written) =>
            process.stderr.write(message, "utf8", written)
        ),
        sleep(1000)
    ])
    process.exit(1)
}

/** Refuses what only GitHub runs, like the full check. */
export async function refuseHere(what: string) {
    if (isLimited()) {
        await refuse(`${what} runs on GitHub, never on your own computer.`)
    }
}

async function refuseIfOverloaded() {
    const [load = 0] = loadavg()
    const cores = cpus().length
    if (isOverloaded(load, cores)) {
        await refuse(
            `this computer is overloaded (a load of ${Math.round(load)} on ${cores} cores).`
        )
    }
}

/**
 * Takes a slot, waiting for one, or refuses once it has waited. The slot is
 * held until it's closed or the process ends. Without one (null), this can't
 * tell what else is running, so the command runs.
 */
export async function takeSlot(ports = SLOTS, wait = WAIT) {
    const until = Date.now() + wait
    let said = false
    for (;;) {
        for (const port of ports) {
            const slot = await listenOn(port)
            if (slot !== "taken") {
                return slot
            }
        }
        if (Date.now() >= until) {
            break
        }
        if (!said) {
            said = true
            console.error(
                `Two tests or type checks are already running on this computer. Waiting up to ${wait / 1000} seconds for one to finish.`
            )
        }
        await sleep(Math.min(LOOK_EVERY, wait))
    }

    // Something else may be on a port, or a holder may be suspended: then
    // there's no saying what's running
    const held = await Promise.all(ports.map(isHeldByThis))
    if (held.every(Boolean)) {
        await refuse(
            `two tests or type checks are already running on this computer, and neither finished in ${wait / 1000} seconds.`
        )
    }
    return null
}

// Listens on a port without keeping the process running for it. Null is any
// failure but the port being taken, like a sandbox that allows no ports.
function listenOn(port: number) {
    return new Promise<Server | "taken" | null>((resolve) => {
        const server = createServer((socket) => {
            // Whoever asked may have gone already
            socket.on("error", () => {})
            socket.unref()
            socket.end(GREETING)
        })
        server.on("error", (error: NodeJS.ErrnoException) =>
            resolve(error.code === "EADDRINUSE" ? "taken" : null)
        )
        server.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
            server.unref()
            resolve(server)
        })
    })
}

// Whether what listens on a port greets as this does
function isHeldByThis(port: number) {
    return new Promise<boolean>((resolve) => {
        const socket = connect({ port, host: "127.0.0.1" })
        const answer = (is_this: boolean) => {
            clearTimeout(longest)
            socket.destroy()
            resolve(is_this)
        }
        const longest = setTimeout(answer, ANSWER_WITHIN, false)
        socket.once("data", (said) => answer(String(said) === GREETING))
        socket.once("error", () => answer(false))
        socket.once("end", () => answer(false))
    })
}

// The slot this process's test run has
let slot: Server | null = null

// Vitest tells a reporter which files a run has before it sets anything up
// for them, and again each time it reruns as it watches. It loads this file
// again for a project with plugins of its own, so `limits_tests` is how one
// copy knows another's reporter.
const reporter: Reporter & { limits_tests: true } = {
    limits_tests: true,
    async onTestRunStart(specifications) {
        const files = new Set(specifications.map(({ moduleId }) => moduleId))
        if (files.size > 1) {
            await refuse(
                `it would run ${files.size} test files, and only one at a time runs on your own computer.`
            )
        }
        // With none, Vitest says so itself
        if (files.size === 1) {
            await refuseIfOverloaded()
            slot ??= await takeSlot()
            // It may have waited a while
            await refuseIfOverloaded()
        }
    },
    onTestRunEnd() {
        slot?.close()
        slot = null
    }
}

/**
 * A Vitest plugin that limits every run that reads the configuration it's in,
 * however it was started. Vitest calls it for each of its projects.
 */
export function limitTests(is_limited = isLimited()): Plugin {
    return {
        name: "app:limit-tests",
        configureVitest({ vitest }) {
            const { reporters } = vitest.config
            const has_it = reporters.some((other) => "limits_tests" in other)
            if (is_limited && !has_it) {
                reporters.push(reporter)
            }
        }
    }
}

/** A Vite plugin that refuses `vite build`, and leaves the dev server be. */
export function refuseBuild(): Plugin {
    return {
        name: "app:refuse-build",
        apply: "build",
        config: () => refuseHere("the build")
    }
}

// Type checks in a slot, which this process holds until the compiler ends
// and it ends the same way, by exit code or signal
async function typecheck(compiler: string, args: string[]) {
    if (isLimited()) {
        await takeSlot()
    }
    const child = spawn(process.execPath, [compiler, ...args], {
        stdio: "inherit"
    })
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
        process.on(signal, () => child.kill(signal))
    }
    child.once("exit", (code, signal) => {
        if (signal === null) {
            process.exit(code ?? 1)
        } else {
            process.removeAllListeners(signal)
            process.kill(process.pid, signal)
        }
    })
}

// Run by itself, rather than loaded by a configuration. Both paths are
// real ones, since a checkout can be reached through a link.
if (
    process.argv[1] !== undefined &&
    existsSync(process.argv[1]) &&
    realpathSync(process.argv[1]) ===
        realpathSync(fileURLToPath(import.meta.url))
) {
    const [command, subject, ...args] = process.argv.slice(2)
    if (command === "typecheck" && subject !== undefined) {
        await typecheck(subject, args)
    } else if (command === "refuse" && subject !== undefined) {
        await refuseHere(subject)
    } else {
        throw new Error(
            'Usage: local-limit.ts typecheck <compiler> [arguments], or refuse "<what>"'
        )
    }
}
