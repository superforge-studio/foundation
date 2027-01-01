// Checks the built server (output/server, or the folder it's given) for a
// value read before it's set as its files load. The smoke test runs it
// first, on GitHub, and it runs alone wherever there's a build:
//
//   node workbench/scripts/check-load-order.mjs
//
// Source files that import each other in a circle load in whichever order
// the first import of any of them sets off. A constant one copies from
// another as it loads, like `const LIVE = { access: ACCESS }`, isn't there
// yet in some of those orders, so a new import somewhere else can break it.
// JavaScript throws when a `const` is read too early, but Vite writes each
// file's constants as `var`, so in the build the copy is `undefined` for
// good and nothing says so. A test loads the files from another place in
// the circle, so it can pass while the build is broken.
//
// So this makes a copy of the build that has `let` where Vite wrote `var`,
// and loads it as the server does, then each part the server only loads
// later (`import()`). Node throws at a value read too early, and says where.
// Nothing's started: loading the server's files is all the build does to
// prerender its pages, and the copy gets none of the shell's variables, so
// no key.
//
// It sees what happens as the files load, and nothing after. Node stops at
// the first in each part, so once that's fixed, the next can show. It can
// miss a TypeScript `namespace`, a `let` given its value on a later line,
// or the whole of a file in another part (`import * as`), handed on too
// early. A part that doesn't load by itself isn't checked, and it says so.
//
// workbench/commit-and-deploy.md, "When the build reads a value too early",
// has what to do about one.
import { spawnSync } from "node:child_process"
import {
    cpSync,
    existsSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync
} from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parseAst } from "vite"

// How long the copy may take to load. A real one takes a second or so
const LOADS_WITHIN = 60_000

// Loads each file it's given in turn, and hands back what the ones that
// failed threw. It ends there, whatever the files left running.
const LOAD = `
    import { writeSync } from "node:fs"
    import { pathToFileURL } from "node:url"
    import { setTimeout as sleep } from "node:timers/promises"
    Error.stackTraceLimit = 100
    const failed = []
    const keep = (file, error) =>
        failed.push({
            file,
            message: String(error?.message ?? error),
            stack: String(error?.stack ?? "")
        })
    // An async function called as a file loads throws here instead
    process.on("unhandledRejection", (error) => keep(null, error))
    for (const file of process.argv.slice(1)) {
        try {
            await import(pathToFileURL(file).href)
        } catch (error) {
            keep(file, error)
        }
    }
    await sleep(10)
    writeSync(3, JSON.stringify(failed))
    process.exit(0)
`

/**
 * Each place the built server in `directory` reads a value before it's set,
 * as a sentence naming the value, the source file that reads it and the one
 * that sets it. Throws when there's no built server there, or it can't be
 * loaded at all.
 */
export function earlyReads(directory) {
    const root = path.resolve(directory)
    if (!existsSync(path.join(root, "server.js"))) {
        throw new Error(
            `No built server in ${directory}, which the build makes`
        )
    }
    // Beside the build, so it finds the same packages
    const copy = realpathSync(
        mkdtempSync(path.join(path.dirname(root), "load-order-"))
    )
    try {
        cpSync(root, copy, { recursive: true })
        const chunks = new Map()
        for (const file of readdirSync(copy, { recursive: true })) {
            if (/\.m?js$/.test(file)) {
                const full = path.join(copy, file)
                const code = throwingWhenEarly(readFileSync(full, "utf8"))
                writeFileSync(full, code)
                chunks.set(full, code)
            }
        }
        const entry = path.join(copy, "server.js")
        const found = new Set()
        for (const failed of loadEach([entry, ...loadedLater(chunks)])) {
            const early = earlyRead(failed, chunks, copy, root)
            if (early !== null) {
                found.add(early)
            } else if (failed.file === entry) {
                const why = (failed.stack || failed.message).replaceAll(
                    copy,
                    root
                )
                throw new Error(
                    `The built server doesn't load with none of the shell's variables, so what it reads too early can't be checked (workbench/commit-and-deploy.md, "When the build reads a value too early"): ${why}`
                )
            } else if (failed.file !== null) {
                console.warn(
                    `  - ${path.relative(copy, failed.file)} doesn't load by itself, so it isn't checked for what it reads too early: ${failed.message}`
                )
            }
        }
        return [...found]
    } finally {
        rmSync(copy, { recursive: true, force: true })
    }
}

// A chunk's code with `let` for the `var` of each value its top level sets,
// which is as long, so every line and column stays where it was
function throwingWhenEarly(code) {
    const statements = parseAst(code).body.map(
        (statement) => statement.declaration ?? statement
    )
    const names = statements.flatMap((each) =>
        (each.declarations ?? [each]).map((declared) => declared.id?.name)
    )
    const starts = statements
        .filter(
            (each) =>
                each.type === "VariableDeclaration" &&
                each.kind === "var" &&
                each.declarations.every(
                    ({ id, init }) =>
                        setsOnce(id.name, init, code) &&
                        (id.name === undefined ||
                            names.indexOf(id.name) ===
                                names.lastIndexOf(id.name))
                )
        )
        .map((each) => each.start)
    let changed = ""
    let done = 0
    for (const start of starts) {
        changed += `${code.slice(done, start)}let`
        done = start + "var".length
    }
    return changed + code.slice(done)
}

// Whether a `var` is there only once it's set where it's written. One with
// no value can be set before that, and an enum reads itself as it's made,
// to add to what's there: `(Level || {})`
function setsOnce(name, init, code) {
    return (
        init !== null &&
        !code.slice(init.start, init.end).includes(`${name} || {}`)
    )
}

// The chunks the server loads as it needs them, with `import()`
function loadedLater(chunks) {
    const later = new Set()
    for (const [file, code] of chunks) {
        for (const [, from] of code.matchAll(
            /\bimport\(\s*["'`](\.[^"'`]+)["'`]\s*\)/g
        )) {
            const target = path.resolve(path.dirname(file), from)
            if (chunks.has(target)) {
                later.add(target)
            }
        }
    }
    return later
}

// Loads each file, in a Node of its own, and answers what the ones that
// couldn't be loaded threw
function loadEach(files) {
    const run = spawnSync(
        process.execPath,
        ["--input-type=module", "--eval", LOAD, ...files],
        {
            env: { PATH: process.env.PATH, NODE_ENV: "production" },
            stdio: ["ignore", "ignore", "pipe", "pipe"],
            encoding: "utf8",
            maxBuffer: 64 * 1024 * 1024,
            timeout: LOADS_WITHIN,
            killSignal: "SIGKILL"
        }
    )
    const answered = run.output?.[3]
    if (run.status !== 0 || !answered) {
        throw new Error(
            `The built server stopped as it loaded (${run.error?.message ?? run.signal ?? run.status}), so what it reads too early can't be checked: ${run.stderr}`
        )
    }
    return JSON.parse(answered)
}

// What a chunk that failed to load read too early, in words, or null when
// it failed for another reason
function earlyRead({ message, stack }, chunks, copy, root) {
    const name = /^Cannot access '(.+)' before initialization$/.exec(
        message
    )?.[1]
    // Where it was, then what called that, down to the file being loaded
    const places = stack.split("\n").flatMap((line) => {
        const at = /(file:\/\/\S+?):(\d+):\d+\)?$/.exec(line)
        const file = at === null ? null : fileURLToPath(at[1])
        return chunks.has(file) ? [{ file, line: Number(at[2]) }] : []
    })
    const [reads] = places
    if (name === undefined || reads === undefined) {
        return null
    }
    const reader = sourceOf(chunks.get(reads.file), reads.line)
    const loading = places.at(-1)
    const caller = sourceOf(chunks.get(loading.file), loading.line)
    const setter = setterOf(name, reads.file, chunks)
    const built = path.relative(
        process.cwd(),
        path.join(root, path.relative(copy, reads.file))
    )
    return [
        reader ?? path.basename(reads.file),
        caller === null || caller === reader ? "" : `, called by ${caller},`,
        // The bundler numbers names two files share: ACCESS$1
        ` reads ${name.replace(/\$\d+$/, "")} as the server loads, before `,
        setter === null ? "it's set" : `${setter} sets it`,
        ` (${built}:${reads.line})`
    ].join("")
}

// The source file that sets `name`: in the chunk that reads it, or else in
// the one other chunk that has it
function setterOf(name, reading, chunks) {
    const sets = new RegExp(
        `^(?:let|const|class) ${name.replaceAll("$", "\\$")}(?![\\w$])`,
        "m"
    )
    const lineIn = (file) => {
        const at = chunks.get(file).search(sets)
        return at === -1 ? [] : [{ file, at }]
    }
    const [own] = lineIn(reading)
    const others = [...chunks.keys()].flatMap(lineIn)
    const set = own ?? (others.length === 1 ? others[0] : undefined)
    if (set === undefined) {
        return null
    }
    const code = chunks.get(set.file)
    return (
        sourceOf(code, code.slice(0, set.at).split("\n").length) ??
        path.basename(set.file)
    )
}

// The source file a line of a chunk came from, which the bundler writes
// above each file's code, or null for a chunk without it
function sourceOf(code, line) {
    const above = code.split("\n").slice(0, line).reverse()
    for (const each of above) {
        const source = /^\/\/(?:#region)? (\S+\.\w+)(?:\?\S*)?$/.exec(each)
        if (source !== null) {
            return source[1]
        }
    }
    return null
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
    const early = earlyReads(process.argv[2] ?? "output/server")
    if (early.length > 0) {
        console.error(
            'The built server reads these before they\'re set, so each is undefined for good (workbench/commit-and-deploy.md, "When the build reads a value too early"):'
        )
        for (const each of early) {
            console.error(`  ✗ ${each}`)
        }
        process.exit(1)
    }
    console.info("The built server sets every value before it's read")
}
