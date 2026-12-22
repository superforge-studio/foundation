// Checks the built server (output/server, or the folder it's given) for a
// value read before it's set as its files load. The smoke test runs it
// first, and it runs alone after `pnpm build`:
//
//   node workbench/scripts/check-load-order.mjs
//
// Source files that import each other in a circle load in whichever order
// the first import of any of them sets off. A constant one copies from
// another as it loads, like `const LIVE = { access: ACCESS }`, isn't there
// yet in some of those orders, so a new import somewhere else can break it.
// In the source that throws. In the build it doesn't: Vite writes each
// file's constants as `var`, so the copy is `undefined` for good and
// nothing says so. A test loads the files from another place in the circle,
// so it can pass while the build is broken.
//
// It follows what each of the build's files (chunks) does as it loads, in
// the order they load: its statements, the functions they call, and the
// callbacks handed to an array's methods. What any other function does
// comes later, once everything's set, and is left alone. It doesn't see
// into an async function, a class's constructor or a callback handed to
// anything else, so it can miss one there, rather than report one that
// isn't.
//
// workbench/commit-and-deploy.md, "When the build reads a value too early",
// has what to do about one.
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parseAst } from "vite"

const FUNCTIONS = new Set([
    "FunctionDeclaration",
    "FunctionExpression",
    "ArrowFunctionExpression"
])

// The array methods that call what they're handed at once
const CALLS_AT_ONCE = new Set([
    "every",
    "filter",
    "find",
    "findIndex",
    "findLast",
    "findLastIndex",
    "flatMap",
    "forEach",
    "map",
    "reduce",
    "reduceRight",
    "some",
    "sort",
    "toSorted"
])

/**
 * Each place the built server in `directory` reads a value before it's set,
 * as a sentence naming the value, the source file that reads it and the one
 * that sets it. Throws when there's no built server there.
 */
export function earlyReads(directory) {
    const root = path.resolve(directory)
    const chunks = new Map()
    for (const file of readdirSync(root, { recursive: true })) {
        if (/\.m?js$/.test(file)) {
            const full = path.join(root, file)
            chunks.set(full, readChunk(full))
        }
    }
    const entry = path.join(root, "server.js")
    if (!chunks.has(entry)) {
        throw new Error(`No built server in ${directory}: run pnpm build first`)
    }

    const ran = loadOrder(entry, chunks)
    const found = new Map()
    for (const chunk of chunks.values()) {
        for (const statement of chunk.body) {
            follow(chunk, usesOf(statement), null, new Set(), {
                chunk,
                statement
            })
        }
    }
    return [...found.values()]

    // Looks at each name of `chunk`'s used as the `running` statement does
    // what it does, and into each function it calls. `moment` is where in
    // the statement that function was called, or null in the statement
    // itself.
    function follow(chunk, used, moment, seen, running) {
        for (const use of used) {
            const at = moment ?? use.at
            const home = homeOf(chunk, use.name, chunks)
            if (home === null) {
                // A global, a package's or Node's own
                continue
            }
            const value = home.chunk.values.get(home.name)
            if (value !== undefined && !isSet(home.chunk, value, at, running)) {
                report(chunk, use, home, value, running)
            }
            const called = home.chunk.functions.get(home.name)
            if (use.called && called !== undefined && !seen.has(called)) {
                seen.add(called)
                follow(home.chunk, usesOfCall(called), at, seen, running)
            }
        }
    }

    // Whether a chunk's value is there at a moment of the running chunk's:
    // set above it, or in a chunk that has run. A value read inside what
    // sets it, as an enum's is, is meant to be.
    function isSet(owner, value, at, running) {
        return owner === running.chunk
            ? value.start <= at
            : ran.get(owner.file) < ran.get(running.chunk.file)
    }

    function report(chunk, use, home, value, running) {
        const key = `${chunk.file} ${use.at}`
        if (!found.has(key)) {
            const reader = placeOf(chunk, use.at)
            const setter = placeOf(home.chunk, value.start)
            const caller = placeOf(running.chunk, running.statement.start)
            // The bundler numbers names two files share: ACCESS$1
            const name = home.name.replace(/\$\d+$/, "")
            const calling =
                caller.name === reader.name ? "" : `, called by ${caller.name},`
            found.set(
                key,
                `${reader.name}${calling} reads ${name} as the server loads, before ${setter.name} sets it (${path.relative(process.cwd(), chunk.file)}:${reader.line})`
            )
        }
    }
}

// The order the chunks run in, by file: each after the ones it imports,
// but those still waiting on it, from the server's entry, then the ones
// only loaded later (`import()`)
function loadOrder(entry, chunks) {
    const ran = new Map()
    const started = new Set()
    const run = (file) => {
        const chunk = chunks.get(file)
        if (chunk === undefined || started.has(file)) {
            return
        }
        started.add(file)
        for (const imported of chunk.sources) {
            run(imported)
        }
        ran.set(file, ran.size)
    }
    for (const file of [entry, ...chunks.keys()]) {
        run(file)
    }
    return ran
}

// A chunk's statements, the functions and values its top level names, what
// it imports from other chunks and what it hands them
function readChunk(file) {
    const code = readFileSync(file, "utf8")
    const { body } = parseAst(code)
    const chunk = {
        file,
        code,
        body,
        functions: new Map(),
        values: new Map(),
        imports: new Map(),
        exports: new Map(),
        sources: []
    }
    for (const outer of body) {
        const from = outer.source?.value?.startsWith(".")
            ? path.resolve(path.dirname(file), outer.source.value)
            : null
        if (from !== null) {
            chunk.sources.push(from)
        }
        for (const each of outer.specifiers ?? []) {
            if (outer.type === "ExportNamedDeclaration") {
                const name = nameOf(each.local)
                chunk.exports.set(
                    nameOf(each.exported),
                    outer.source === null ? { name } : { name, from }
                )
            } else if (from !== null && each.type === "ImportSpecifier") {
                chunk.imports.set(each.local.name, {
                    name: nameOf(each.imported),
                    from
                })
            }
        }
        const statement = outer.declaration ?? outer
        if (statement.type === "FunctionDeclaration" && statement.id) {
            // There before anything runs, so never set too late
            chunk.functions.set(statement.id.name, statement)
        } else if (statement.type === "ClassDeclaration" && statement.id) {
            chunk.values.set(statement.id.name, statement)
        } else if (statement.type === "VariableDeclaration") {
            for (const declared of statement.declarations) {
                // `var x;` is set by whatever assigns it, which isn't
                // followed
                if (declared.init === null) {
                    continue
                }
                for (const name of namesIn(declared.id)) {
                    if (!chunk.values.has(name)) {
                        chunk.values.set(name, declared)
                    }
                }
                const init = unwrapped(declared.init)
                if (
                    declared.id.type === "Identifier" &&
                    FUNCTIONS.has(init.type)
                ) {
                    chunk.functions.set(declared.id.name, init)
                }
            }
        }
    }
    return chunk
}

// Which chunk's top level a name in `chunk` is, and what it's called
// there, or null when it's none's
function homeOf(chunk, name, chunks, passed = new Set()) {
    if (chunk.values.has(name) || chunk.functions.has(name)) {
        return { chunk, name }
    }
    const imported = chunk.imports.get(name)
    return imported === undefined
        ? null
        : exportOf(imported.from, imported.name, chunks, passed)
}

function exportOf(file, name, chunks, passed) {
    const chunk = chunks.get(file)
    const exported = chunk?.exports.get(name)
    // Two chunks can hand a name back and forth
    if (exported === undefined || passed.has(`${file} ${name}`)) {
        return null
    }
    passed.add(`${file} ${name}`)
    if (exported.from === undefined) {
        return homeOf(chunk, exported.name, chunks, passed)
    }
    return exported.from === null
        ? null
        : exportOf(exported.from, exported.name, chunks, passed)
}

const uses = new WeakMap()

// The top-level names a statement uses as it runs: where, and whether it
// calls each. A function or a class only declared uses none of what its
// body does.
function usesOf(statement) {
    return usesOnce(statement, (use) =>
        visit(statement, namesInBlocks(statement), use)
    )
}

// And those a function uses as it's called
function usesOfCall(made) {
    return usesOnce(made, (use) => runFunction(made, new Set(), use))
}

function usesOnce(node, look) {
    const known = uses.get(node)
    if (known !== undefined) {
        return known
    }
    const found = []
    look((name, at, called) => found.push({ name, at, called }))
    uses.set(node, found)
    return found
}

// What a function does when it's called, but an async one or a generator,
// part of which comes later
function runFunction(made, hidden, use) {
    if (!made.async && !made.generator) {
        const own = new Set([
            ...hidden,
            ...made.params.flatMap(namesIn),
            ...namesDeclared(made.body)
        ])
        visit(made.params, own, use)
        visit(made.body, own, use)
    }
}

// Calls `use` with each name `node` uses as it runs, where, and whether
// it's called, but the `hidden` ones, which are a function's or a block's
// own. The functions it only makes run later, so they're left out.
function visit(node, hidden, use) {
    if (node === null || typeof node !== "object") {
        return
    } else if (Array.isArray(node)) {
        for (const each of node) {
            visit(each, hidden, use)
        }
        return
    } else if (FUNCTIONS.has(node.type)) {
        return
    }
    const go = (each) => visit(each, hidden, use)
    // A function that's run where it's written, or handed to what runs it
    const run = (each) => {
        const made = unwrapped(each)
        if (FUNCTIONS.has(made.type)) {
            runFunction(made, hidden, use)
        } else if (made.type === "Identifier") {
            if (!hidden.has(made.name)) {
                use(made.name, made.start, true)
            }
        } else {
            go(made)
        }
    }
    switch (node.type) {
        case "ImportDeclaration":
        case "ExportAllDeclaration":
        case "BreakStatement":
        case "ContinueStatement":
        case "MetaProperty":
            return
        case "Identifier":
            if (!hidden.has(node.name)) {
                use(node.name, node.start, false)
            }
            return
        case "ExportNamedDeclaration":
            // `export { x }` hands on x itself, whatever it's set to later
            go(node.declaration)
            return
        case "CallExpression":
        case "NewExpression": {
            const callee = unwrapped(node.callee)
            run(callee)
            const at_once =
                callee.type === "MemberExpression" &&
                !callee.computed &&
                CALLS_AT_ONCE.has(callee.property.name)
            for (const argument of node.arguments) {
                if (at_once) {
                    run(argument)
                } else {
                    go(argument)
                }
            }
            return
        }
        case "MemberExpression":
            go(node.object)
            if (node.computed) {
                go(node.property)
            }
            return
        case "Property":
            if (node.computed) {
                go(node.key)
            }
            go(node.value)
            return
        case "VariableDeclarator":
            go(node.init)
            return
        case "AssignmentExpression":
            if (node.left.type !== "Identifier") {
                go(node.left)
            }
            go(node.right)
            return
        case "UnaryExpression":
            // `typeof x` asks whether it's there
            if (node.operator !== "typeof") {
                go(node.argument)
            }
            return
        case "ClassDeclaration":
        case "ClassExpression":
            go(node.superClass)
            for (const member of node.body.body) {
                if (member.computed) {
                    go(member.key)
                }
                if (member.type === "StaticBlock") {
                    go(member.body)
                } else if (member.static) {
                    go(member.value)
                }
            }
            return
        case "LabeledStatement":
            go(node.body)
            return
        default:
            for (const [key, value] of Object.entries(node)) {
                if (key !== "type") {
                    go(value)
                }
            }
    }
}

function unwrapped(node) {
    return node.type === "ParenthesizedExpression"
        ? unwrapped(node.expression)
        : node
}

// The names the blocks inside a top-level statement declare, like a loop's,
// which are never another file's constant of the same name
function namesInBlocks(statement) {
    const inner = statement.declaration ?? statement
    return inner?.type === "VariableDeclaration" ||
        inner?.type === "ClassDeclaration"
        ? new Set()
        : namesDeclared(statement)
}

// Every name declared in a function's body or a block, but in the functions
// inside it
function namesDeclared(node) {
    const own = new Set()
    const look = (each) => {
        if (each === null || typeof each !== "object") {
            return
        } else if (Array.isArray(each)) {
            each.forEach(look)
            return
        } else if (each.type === "VariableDeclarator") {
            for (const name of namesIn(each.id)) {
                own.add(name)
            }
        } else if (each.type === "CatchClause") {
            for (const name of namesIn(each.param)) {
                own.add(name)
            }
        } else if (/^(Function|Class)/.test(each.type) && each.id) {
            own.add(each.id.name)
        }
        if (!FUNCTIONS.has(each.type)) {
            Object.values(each).forEach(look)
        }
    }
    look(node)
    return own
}

// The names a pattern sets: `x`, `{ a, b: c }`, `[d, ...rest]`
function namesIn(pattern) {
    switch (pattern?.type) {
        case "Identifier":
            return [pattern.name]
        case "ObjectPattern":
            return pattern.properties.flatMap((each) =>
                namesIn(each.type === "RestElement" ? each : each.value)
            )
        case "ArrayPattern":
            return pattern.elements.flatMap(namesIn)
        case "AssignmentPattern":
            return namesIn(pattern.left)
        case "RestElement":
            return namesIn(pattern.argument)
        default:
            return []
    }
}

// An import's or an export's name, which can be a string
function nameOf(node) {
    return node.name ?? node.value
}

// Where something in a chunk is: its line, and the source file it came
// from, which the bundler writes above each file's code, or else the
// chunk's own name
function placeOf({ file, code }, at) {
    const before = code.slice(0, at)
    const sources = before.matchAll(
        /^\/\/(?:#region)? (\S+\.[cm]?[jt]sx?)(?:\?\S*)?$/gm
    )
    return {
        name: [...sources].at(-1)?.[1] ?? path.basename(file),
        line: before.split("\n").length
    }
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
