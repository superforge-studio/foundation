// Checks that no test replaces one of the app's own files whole. CI's static
// checks run it (check.sh), before any test does:
//
//   node workbench/scripts/stand-ins.mjs          says which do
//   node workbench/scripts/stand-ins.mjs --fix    makes each keep the rest
//
// The app's own files are the ones no update from the template touches, so
// each app's has more in it than the template's: the `app.ts` beside each
// list, `app-events.ts` and the like, and a site's own content
// (source/frontend/content/). A test that stands in for a whole one with the
// one value it needs passes in the template, and fails in an app whose code
// reads anything else from it. So a stand-in keeps the rest of the file:
//
//   vi.mock("../app", async (importOriginal) => ({
//       ...(await importOriginal<typeof import("../app")>()),
//       APP_LIST: []
//   }))
//
// One that can't, since the real file loads what the test stands in for,
// says why in a comment just above it, `whole-stand-in: <why>`, and is typed
// as the file is, so one with more in it fails the typecheck:
//
//   // whole-stand-in: the real one loads the sender this test replaces
//   vi.mock("../app", (): typeof import("../app") => ({ APP_LIST: [] }))
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, posix, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { parseAst } from "vite"

const OWN = [/(^|\/)app(-[a-z-]+)?$/, /^source\/frontend\/content\//]

// How many lines above a stand-in its reason can start
const REASON_WITHIN = 4

/** Each stand-in for a whole file of the app's own in a test's source. */
export function wholeIn(source, file) {
    const found = []
    const visit = (node) => {
        if (node === null || typeof node !== "object") {
            return
        } else if (Array.isArray(node)) {
            node.forEach(visit)
            return
        }
        const module = replacedBy(node)
        const factory = node.arguments?.[1]
        if (
            module !== null &&
            OWN.some((own) => own.test(placeOf(module, file))) &&
            /^(Arrow)?Function/.test(factory?.type) &&
            factory.params.length === 0 &&
            !source.slice(factory.start, factory.end).includes("importActual")
        ) {
            const line = source.slice(0, node.start).split("\n").length
            const above = source
                .split("\n")
                .slice(Math.max(0, line - 1 - REASON_WITHIN), line)
                .join("\n")
            if (!/whole-stand-in: \S/.test(above)) {
                found.push({ line, module, factory, typed: isTyped(node) })
            }
        }
        for (const key in node) {
            if (key !== "start" && key !== "end") {
                visit(node[key])
            }
        }
    }
    visit(
        parseAst(source, { lang: file.endsWith("x") ? "tsx" : "ts" }, file).body
    )
    return found
}

/**
 * A test's source with each of its whole stand-ins keeping the rest of the
 * file, and the lines of those only a person can change.
 */
export function keepingTheRest(source, file) {
    const edits = []
    const left = []
    for (const { line, module, factory, typed } of wholeIn(source, file)) {
        const answered = answerOf(factory)
        if (answered === null) {
            left.push(line)
            continue
        }
        const original = typed
            ? "importOriginal()"
            : `importOriginal<typeof import(${JSON.stringify(module)})>()`
        edits.push(
            [answered.start + 1, answered.start + 1, `...(await ${original}),`],
            [
                factory.start,
                factory.body.start -
                    source
                        .slice(factory.start, factory.body.start)
                        .split("=>")
                        .at(-1).length,
                "async (importOriginal) =>"
            ]
        )
    }
    // From the last one back, so each place is still where it was
    const fixed = edits
        .sort(([one], [other]) => other - one)
        .reduce(
            (text, [from, to, words]) =>
                text.slice(0, from) + words + text.slice(to),
            source
        )
    return { fixed, left }
}

// The module a `vi.mock` or `vi.doMock` stands in for, as it's written
function replacedBy(node) {
    if (
        node.type !== "CallExpression" ||
        node.callee.type !== "MemberExpression" ||
        node.callee.object.name !== "vi" ||
        !["mock", "doMock"].includes(node.callee.property.name)
    ) {
        return null
    }
    const [module] = node.arguments
    const named = module?.type === "ImportExpression" ? module.source : module
    return typeof named?.value === "string" ? named.value : null
}

// Written `vi.mock(import("../app"), …)`, which types the original by itself
function isTyped(node) {
    return node.arguments[0].type === "ImportExpression"
}

// Where a module is from the root, like `source/backend/jobs/app`, or a
// package's own name
function placeOf(module, file) {
    const named = module.replace(/\.tsx?$/, "")
    if (named.startsWith("@/")) {
        return `source/${named.slice(2)}`
    }
    return named.startsWith(".") ? posix.join(dirname(file), named) : named
}

// The object an arrow function answers, by itself or as its last line
function answerOf({ type, body }) {
    const last = body.type === "BlockStatement" ? body.body.at(-1) : null
    const answered =
        last?.type === "ReturnStatement" ? last.argument : (last ?? body)
    const object =
        answered?.type === "ParenthesizedExpression"
            ? answered.expression
            : answered
    return type === "ArrowFunctionExpression" &&
        object?.type === "ObjectExpression"
        ? object
        : null
}

function main(fix) {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
    const files = readdirSync(join(root, "source"), {
        recursive: true,
        encoding: "utf8"
    })
        .map((name) => `source/${name.split(sep).join("/")}`)
        .filter((file) => /\/tests\/.*\.tsx?$|\.test\.tsx?$/.test(file))
        .sort()
    const whole = []
    const changed = []
    for (const file of files) {
        const source = readFileSync(join(root, file), "utf8")
        if (!/\bvi\s*\.\s*(do)?mock\(/i.test(source)) {
        } else if (fix) {
            const { fixed, left } = keepingTheRest(source, file)
            if (fixed !== source) {
                writeFileSync(join(root, file), fixed)
                changed.push(file)
            }
            whole.push(...left.map((line) => `${file}:${line}`))
        } else {
            whole.push(
                ...wholeIn(source, file).map(
                    ({ line, module }) => `${file}:${line} replaces ${module}`
                )
            )
        }
    }
    if (changed.length > 0) {
        console.info(
            `These keep the rest of the file now. Run \`pnpm format\`, then each of them:\n${changed.map((file) => `  ${file}`).join("\n")}`
        )
    }
    if (whole.length === 0) {
        console.info("No test replaces a file of the app's own whole.")
        return
    }
    console.error(
        `${fix ? "These need changing by hand" : "These replace a file of the app's own whole"}:
${whole.map((each) => `  ${each}`).join("\n")}

An app's own file can hold more than the template's, so keep the rest of it:

  vi.mock("../app", async (importOriginal) => ({
      ...(await importOriginal<typeof import("../app")>()),
      APP_LIST: []
  }))
${fix ? "" : "\n`node workbench/scripts/stand-ins.mjs --fix` writes that for each of them.\n"}
If the real file can't be loaded there, say why just above, and type it:

  // whole-stand-in: <why>
  vi.mock("../app", (): typeof import("../app") => ({ APP_LIST: [] }))`
    )
    process.exitCode = 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    main(process.argv.includes("--fix"))
}
