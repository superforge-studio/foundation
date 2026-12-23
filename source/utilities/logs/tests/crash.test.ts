import { spawn } from "node:child_process"
import { once } from "node:events"
import { text } from "node:stream/consumers"
import { setTimeout as sleep } from "node:timers/promises"
import { describe, expect, test } from "vitest"
import { SECRET } from "../names"

// A crash, in a process of its own, started as the server is (package.json's
// `start`): source/tracing.ts first, and then the code that crashes

const KEY = `api_${"k3y".repeat(10)}`

// A failed query, as Drizzle throws one, for a customer whose message has a
// key in it, and one that writes a secret with nothing about it that says so
const QUERIES = `
import { DrizzleQueryError } from "drizzle-orm/errors"
const refused = Object.assign(new Error("violates check constraint"), {
    severity: "ERROR", routine: "ExecConstraints", code: "23514",
    constraint: "texts_length", detail: "Failing row contains (Ada, plain-one)."
})
const text = new DrizzleQueryError(
    'insert into "texts" ("name", "email", "body") values ($1, $2, $3)',
    ["Ada", "ada@example.com", "My key is ${KEY}, thanks"], refused)
const feed = new DrizzleQueryError(
    'insert into "feeds" ("feed_token") values ($1)', ["plain-one"], refused)
`

function start(code: string) {
    const child = spawn(
        process.execPath,
        [
            "--disable-warning=ExperimentalWarning",
            "--import",
            "./source/tracing.ts",
            "--input-type=module",
            "--eval",
            `${QUERIES}\n${code}`
        ],
        {
            env: {
                ...process.env,
                NODE_OPTIONS: "",
                OTEL_TRACES_EXPORTER: "none"
            },
            stdio: ["ignore", "pipe", "pipe"]
        }
    )
    const exited = new Promise<number | null>((resolve) =>
        child.on("exit", resolve)
    )
    return { child, exited }
}

// What a process that crashes says, and how it exits. One that doesn't
// exits 0 after ten seconds
async function crash(code: string) {
    const { child, exited } = start(
        `setTimeout(() => process.exit(0), 10_000)\n${code}`
    )
    const [out, error, status] = await Promise.all([
        text(child.stdout),
        text(child.stderr),
        exited
    ])
    return { out, error, status }
}

describe("a crash is logged as any error is, and exits 1", {
    timeout: 20_000
}, () => {
    test.each([
        ["thrown", "setTimeout(() => { throw ERROR })", "uncaughtException"],
        ["a promise's", "Promise.reject(ERROR)", "unhandledRejection"],
        ["thrown as it starts", "throw ERROR", "unhandledRejection"]
    ])("one that's %s", async (_, code, origin) => {
        const [text_crash, feed_crash] = await Promise.all([
            crash(code.replace("ERROR", "text")),
            crash(code.replace("ERROR", "feed"))
        ])

        expect(text_crash.status).toBe(1)
        const line = JSON.parse(text_crash.out)
        expect(line).toMatchObject({
            level: "error",
            message: "The server crashed",
            origin,
            error: {
                message: "violates check constraint",
                constraint: "texts_length",
                params: [
                    "Ada",
                    "ada@example.com",
                    `My key is ${SECRET}, thanks`
                ]
            }
        })
        expect(line.error.stack).toMatch(/^at /)

        expect(feed_crash.status).toBe(1)
        expect(JSON.parse(feed_crash.out).error).toMatchObject({
            message: "violates check constraint",
            query: 'insert into "feeds" ("feed_token") values ($1)',
            params: SECRET
        })

        for (const { out, error } of [text_crash, feed_crash]) {
            expect(out).not.toContain("k3y")
            expect(out).not.toContain("plain-one")
            expect(error).toBe("")
        }
    })
})

// More than a pipe holds, so the last of it waits to be written, and then a
// crash, once it's said on stderr that it's coming
const MANY_LINES = `for (let line = 0; line < 100; line++) {
    console.info("A line", { text: "word ".repeat(400) })
}
setTimeout(() => { process.stderr.write("now"); throw text })`

test("a crash says each error of several", { timeout: 20_000 }, async () => {
    const { out, status } = await crash(
        `setTimeout(() => {
            throw new AggregateError([new Error("No answer at 10.0.0.1:5432"), text])
        })`
    )
    expect(status).toBe(1)
    expect(JSON.parse(out).error.errors).toMatchObject([
        { message: "No answer at 10.0.0.1:5432" },
        { params: ["Ada", "ada@example.com", `My key is ${SECRET}, thanks`] }
    ])
})

test("a worker's crash is its starter's to handle, as ever", {
    timeout: 20_000
}, async () => {
    const { out, status } = await crash(
        `import { Worker } from "node:worker_threads"
        const worker = new Worker(
            new URL("data:text/javascript,setTimeout(() => { throw new Error('in the worker') })"),
            { execArgv: ["--import", "./source/tracing.ts"] }
        )
        worker.on("error", (error) => {
            console.info("The starter heard", { problem: error.message })
            process.exit(0)
        })`
    )
    expect(JSON.parse(out)).toMatchObject({
        message: "The starter heard",
        problem: "in the worker"
    })
    expect(status).toBe(0)
})

describe("a crash exits, however its logging goes", { timeout: 20_000 }, () => {
    test.each([
        [
            "the logging throws",
            "console.error = () => { throw text }; setTimeout(() => { throw text })"
        ],
        [
            "the error throws as it's read",
            `const odd = new Error("odd")
            for (const name of ["name", "message", "stack", "cause"]) {
                Object.defineProperty(odd, name, { enumerable: true, get() { throw text } })
            }
            setTimeout(() => { throw odd })`
        ],
        [
            "another comes while it's logged",
            `const log = console.error
            console.error = (...logged) => { log(...logged); Promise.reject(text); throw text }
            setTimeout(() => { throw text })`
        ]
    ])("when %s", async (_, code) => {
        const { out, error, status } = await crash(code)
        expect(status).toBe(1)
        expect(`${out}${error}`).toContain("The server crashed")
        expect(`${out}${error}`).not.toContain("k3y")
    })

    test("when nothing can be written", async () => {
        const { out, error, status } = await crash(
            `for (const stream of [process.stdout, process.stderr]) {
                stream.write = () => { throw text }
            }
            setTimeout(() => { throw text })`
        )
        expect({ out, error, status }).toEqual({
            out: "",
            error: "",
            status: 1
        })
    })

    test("when whatever reads the logs has stopped", async () => {
        const { child, exited } = start(MANY_LINES)
        // Neither read nor closed
        const status = await Promise.race([exited, sleep(15_000)])
        child.kill("SIGKILL")
        expect(status).toBe(1)
    })

    test("when a stop that was under way exits first", async () => {
        // Its line still waiting to be written
        const { child, exited } = start(
            `${MANY_LINES}\nsetTimeout(() => process.exit(0), 200)`
        )
        const status = await Promise.race([exited, sleep(15_000)])
        child.kill("SIGKILL")
        expect(status).toBe(1)
    })

    test("after the lines waiting ahead of it are written", async () => {
        const { child, exited } = start(MANY_LINES)
        await once(child.stderr, "data")
        const lines = (await text(child.stdout)).trim().split("\n")
        expect(await exited).toBe(1)
        expect(lines).toHaveLength(101)
        expect(JSON.parse(lines.at(-1) ?? "").message).toBe(
            "The server crashed"
        )
    })
})
