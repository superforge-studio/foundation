import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import ts from "typescript"
import { describe, expect, test } from "vitest"

// Headless, kept (workbench/writing-code.md, "Headless"): every read and
// write of the app's data goes through an operation in backend/ and a route
// under /api. That's how people reach it, and also how Claude does, through
// the app's MCP, whose `list_routes` lists every route that says who may
// call it (backend/mcp/). A screen that read the data any other way would
// show what Claude never sees, and nothing else would fail.
//
// So the code a page runs, everything in frontend/ and the utilities/ it
// shares with the server, reaches the server only through the API's typed
// client. It imports nothing from database/, not even a type. It imports
// no value from backend/ but client.ts: a type is fine as `import type`,
// which ships nothing. With `verbatimModuleSyntax`, an import whose names
// are all marked `type` still loads its module, so it counts as a value.
// It imports no value from the server's own files (server.ts, app.ts and
// the rest at the top of source/), and no TanStack server function, which
// runs on the server outside /api. A file is read whether or not it means
// to cross, so a screen that does fails here the day it's written. A test
// is left out: it runs in Node and ships in no page.
//
// Nothing crosses, in the template or in Skylevel, so there's no list of
// exceptions. A screen that needs data asks a route for it, and a constant
// both sides need goes in utilities/.

const SOURCE = join(import.meta.dirname, "..", "..")

/** What crossing a kind of line breaks, and what to do instead. */
const RULES = {
    database:
        "A page never reads the database, so whatever it shows Claude can read through the app's MCP too. Add an operation in backend/ and a route under /api that calls it, and call the route through the typed client (@/backend/client), in a query in frontend/queries/. The data's types come from the client.",
    backend:
        "Only the typed client (@/backend/client) crosses from backend/ into a page. Call the route through it. A type is fine as `import type`, which ships nothing, and a value both sides need goes in utilities/.",
    server: "The server's own files never run in a page. Reach what they do through a route under /api and the typed client; what both sides need goes in utilities/.",
    "server-function":
        "No TanStack server functions: one runs on the server outside /api, where the app's MCP never sees it. Add an operation in backend/ and a route under /api that calls it, and call the route through the typed client (@/backend/client)."
} as const

// TanStack Start's packages, and what of theirs runs on the server for a
// page: a server function, its middleware, and the helpers only a server
// function or the server itself calls
const START = /^@tanstack\/(react-start|start-[a-z-]+)(\/|$)/
const SERVER_FUNCTIONS = new Set([
    "createServerFn",
    "createServerOnlyFn",
    "createMiddleware",
    "useServerFn"
])
const SERVER_ONLY = /^@tanstack\/react-start\/server$/

/** An import that broke a rule, and how to keep it instead. */
type Broken = {
    line: number
    imports: string
    rule: keyof typeof RULES
    fix: string
}

/** One import, export-from or `import()` of a file, as written. */
type Import = {
    line: number
    module: string
    type_only: boolean
    // The names it takes, as their module exports them, "*" for all
    names: string[]
}

/** Every module a file's source imports, and whether only as types. */
function importsOf(source: string, file: string): Import[] {
    const tree = ts.createSourceFile(
        file,
        source,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    )
    const found: Import[] = []
    const add = (
        node: ts.Node,
        module: ts.Node,
        rest: Omit<Import, "line" | "module">
    ) => {
        if (ts.isStringLiteral(module)) {
            const { line } = tree.getLineAndCharacterOfPosition(
                node.getStart(tree)
            )
            found.push({ line: line + 1, module: module.text, ...rest })
        }
    }
    const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node)) {
            const clause = node.importClause
            const names: string[] = []
            if (clause?.name) {
                names.push("default")
            }
            const bindings = clause?.namedBindings
            if (bindings && ts.isNamespaceImport(bindings)) {
                names.push("*")
            } else if (bindings) {
                for (const element of bindings.elements) {
                    names.push((element.propertyName ?? element.name).text)
                }
            }
            add(node, node.moduleSpecifier, {
                type_only: clause?.isTypeOnly ?? false,
                names
            })
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
            const clause = node.exportClause
            add(node, node.moduleSpecifier, {
                type_only: node.isTypeOnly,
                names:
                    clause && ts.isNamedExports(clause)
                        ? clause.elements.map(
                              (element) =>
                                  (element.propertyName ?? element.name).text
                          )
                        : ["*"]
            })
        } else if (
            ts.isCallExpression(node) &&
            node.expression.kind === ts.SyntaxKind.ImportKeyword &&
            node.arguments[0]
        ) {
            add(node, node.arguments[0], { type_only: false, names: ["*"] })
        } else if (
            ts.isImportTypeNode(node) &&
            ts.isLiteralTypeNode(node.argument)
        ) {
            add(node, node.argument.literal, { type_only: true, names: [] })
        }
        ts.forEachChild(node, visit)
    }
    visit(tree)
    return found
}

/**
 * Where in source/ a module is, like "backend/users/routes", or null for a
 * package or a file outside it.
 */
function placeOf(module: string, file: string): string | null {
    if (module.startsWith("@/")) {
        return module.slice(2)
    }
    if (module.startsWith(".")) {
        const place = relative(
            SOURCE,
            resolve(dirname(join(SOURCE, file)), module)
        )
        return place.startsWith("..") ? null : place.split(sep).join("/")
    }
    return null
}

/** Which rule an import breaks, if any. */
function ruleBroken(found: Import, file: string): keyof typeof RULES | null {
    const place = placeOf(found.module, file)
    if (place !== null) {
        const [top] = place.split("/")
        if (top === "database") {
            return "database"
        }
        if (found.type_only || top === "frontend" || top === "utilities") {
            return null
        }
        if (top === "backend") {
            return /^backend\/client(\.ts)?$/.test(place) ? null : "backend"
        }
        return "server"
    }
    if (
        !found.type_only &&
        START.test(found.module) &&
        (SERVER_ONLY.test(found.module) ||
            found.names.some(
                (name) => name === "*" || SERVER_FUNCTIONS.has(name)
            ))
    ) {
        return "server-function"
    }
    return null
}

/** Which rules a file's source breaks, import by import. */
function brokenIn(source: string, file: string): Broken[] {
    return importsOf(source, file).flatMap((found) => {
        const rule = ruleBroken(found, file)
        return rule === null
            ? []
            : [
                  {
                      line: found.line,
                      imports: found.module,
                      rule,
                      fix: RULES[rule]
                  }
              ]
    })
}

// Every file a page may run: frontend/'s and utilities/', but tests
const PAGE_FILES = ["frontend", "utilities"]
    .flatMap((folder) =>
        readdirSync(join(SOURCE, folder), {
            recursive: true,
            encoding: "utf8"
        })
            .filter((name) => /\.tsx?$/.test(name))
            .map((name) => `${folder}/${name.split(sep).join("/")}`)
    )
    .filter(
        (file) => !/(^|\/)tests\//.test(file) && !/\.test\.tsx?$/.test(file)
    )
    .sort()

test("the guard reads every file a page may run, the template's own among them", () => {
    expect(PAGE_FILES).toEqual(
        expect.arrayContaining([
            "frontend/router.tsx",
            "frontend/routes/__root.tsx",
            "frontend/queries/auth.ts",
            "frontend/visitors/browser.ts",
            "frontend/components/dashboard/shell.tsx",
            "utilities/build.ts",
            "utilities/permissions/index.ts"
        ])
    )
})

describe("every file a page may run reaches the server only through the API", () => {
    test.each(PAGE_FILES)("%s", (file) => {
        expect(
            brokenIn(readFileSync(join(SOURCE, file), "utf8"), file)
        ).toEqual([])
    })
})

describe("the rules", () => {
    const FILE = "frontend/components/dashboard/reports.tsx"
    const rulesOf = (source: string) =>
        brokenIn(source, FILE).map(({ line, imports, rule }) => ({
            line,
            imports,
            rule
        }))

    test("the typed client, a type, utilities/ and frontend/ keep to them", () => {
        expect(
            rulesOf(
                [
                    `import { client } from "@/backend/client"`,
                    `import type { TeamRole } from "@/backend/auth/access"`,
                    `export type { LiveEvent } from "@/backend/live/routes"`,
                    `import { allows } from "@/utilities/permissions"`,
                    `import { Screen } from "../layout"`,
                    `import { useQuery } from "@tanstack/react-query"`,
                    `import { createFileRoute } from "@tanstack/react-router"`,
                    `type Run = Awaited<ReturnType<typeof import("@/backend/workflows/runs").runOf>>`
                ].join("\n")
            )
        ).toEqual([])
    })

    test("the database breaks them, however it's imported, a type of it too", () => {
        expect(
            rulesOf(
                [
                    `import { appDatabase } from "@/database"`,
                    `import { users } from "@/database/schema"`,
                    `import type { Database } from "@/database"`,
                    `import { connect } from "../../../database/index"`,
                    `const database = await import("@/database")`,
                    `type Users = typeof import("@/database/schema").users`
                ].join("\n")
            ).map(({ line, rule }) => ({ line, rule }))
        ).toEqual([
            { line: 1, rule: "database" },
            { line: 2, rule: "database" },
            { line: 3, rule: "database" },
            { line: 4, rule: "database" },
            { line: 5, rule: "database" },
            { line: 6, rule: "database" }
        ])
    })

    test("a value from backend/ but the client breaks them, a name marked type among them", () => {
        expect(
            rulesOf(
                [
                    `import { listUsers } from "@/backend/users/list"`,
                    `import { type TeamRole } from "@/backend/auth/access"`,
                    `export { ROLES } from "@/backend/auth/access"`,
                    `import { apiWith } from "@/backend"`,
                    `import { notify } from "../../../backend/push/notify"`
                ].join("\n")
            )
        ).toEqual([
            { line: 1, imports: "@/backend/users/list", rule: "backend" },
            { line: 2, imports: "@/backend/auth/access", rule: "backend" },
            { line: 3, imports: "@/backend/auth/access", rule: "backend" },
            { line: 4, imports: "@/backend", rule: "backend" },
            {
                line: 5,
                imports: "../../../backend/push/notify",
                rule: "backend"
            }
        ])
    })

    test("the server's own files break them", () => {
        expect(
            rulesOf(
                [
                    `import { syncAppTeam } from "@/server"`,
                    `import { traced } from "../../../tracing"`
                ].join("\n")
            ).map(({ rule }) => rule)
        ).toEqual(["server", "server"])
    })

    test("a TanStack server function breaks them", () => {
        expect(
            rulesOf(
                [
                    `import { createServerFn } from "@tanstack/react-start"`,
                    `import { createServerOnlyFn as only } from "@tanstack/react-start"`,
                    `import { useServerFn } from "@tanstack/react-start"`,
                    `import * as start from "@tanstack/react-start"`,
                    `import { getRequest } from "@tanstack/react-start/server"`,
                    `import type { createStart } from "@tanstack/react-start"`,
                    `import { createClientOnlyFn } from "@tanstack/react-start"`
                ].join("\n")
            ).map(({ line, rule }) => ({ line, rule }))
        ).toEqual([
            { line: 1, rule: "server-function" },
            { line: 2, rule: "server-function" },
            { line: 3, rule: "server-function" },
            { line: 4, rule: "server-function" },
            { line: 5, rule: "server-function" }
        ])
    })

    test("a failure names the import and what to do instead", () => {
        expect(
            brokenIn(`import { users } from "@/database/schema"`, FILE)
        ).toEqual([
            {
                line: 1,
                imports: "@/database/schema",
                rule: "database",
                fix: RULES.database
            }
        ])
    })
})
