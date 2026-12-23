import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import ts from "typescript"
import { describe, expect, test } from "vitest"
import { AREA_TITLES, AREAS } from "@/utilities/permissions"

// Nothing the dashboards show names a file of the code. The people who read
// them run a business, and `backend/auth/app.ts` tells them nothing they can
// use, so every .ts and .tsx under components/dashboard/, and under every
// folder of routes whose route.tsx wraps its pages in `data-private`, as the
// admin's does, fails here when its words have a file's name in them, or a
// folder of the code's.
//
// A file's name belongs in a prompt for Claude Code (../prompt.tsx), which
// is for an agent, so what's in anything named a prompt, like the `prompt`
// of a `CopyPrompt` or a function called `promptFor`, isn't read, and
// neither are comments, imports and an `Error`'s message, which is for
// whoever builds. Words the rule shouldn't hold to say
// why, on their line or in the three lines above it:
// `plain-words-exception: <why>`.

const DASHBOARD = join(import.meta.dirname, "..")
const SOURCE = join(DASHBOARD, "..", "..", "..")
const ROUTES = join(SOURCE, "frontend", "routes")

// A file of the code by its ending, `auth/app.ts`, or a folder of it by how
// it starts, `components/forms/`. A slash alone isn't one: "source/medium"
// and an address of the site's are words like any other
const CODE_FILE =
    /[\w$.*/-]*\w\.(?:[cm]?[jt]sx?|mdx?|css|json|sql|toml|ya?ml)(?![\w-])/
const CODE_FOLDER =
    /(?<![\w./-])(?:(?:frontend|backend|utilities|workbench)\/[\w-]+|source\/(?:frontend|backend|database|utilities)|(?:components|content|database|routes)\/[\w-]+\/)[\w/-]*/

/** The path or file's name in `words`, or null when they have none. */
function codeNamedIn(words: string) {
    return (CODE_FILE.exec(words) ?? CODE_FOLDER.exec(words))?.[0] ?? null
}

// Whether a node is a prompt, or makes one: an attribute, a property, a
// variable or a function with `prompt` in its name, but for a component,
// like `NotificationsPrompt`, whose words are on the screen
function isPrompt(node: ts.Node) {
    const name =
        ts.isJsxAttribute(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isVariableDeclaration(node) ||
        ts.isFunctionDeclaration(node)
            ? (node.name?.getText() ?? "")
            : ""
    return /prompt/i.test(name) && !/^[A-Z]\w*[a-z]/.test(name)
}

/** Each of a file's words that names a file of the code, line by line. */
function namedIn(source: string, file = "screen.tsx") {
    const parsed = ts.createSourceFile(
        file,
        source,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    )
    const lines = source.split("\n")
    const named: { line: number; names: string }[] = []
    function visit(node: ts.Node) {
        if (
            ts.isImportDeclaration(node) ||
            ts.isExportDeclaration(node) ||
            ts.isTypeNode(node) ||
            isPrompt(node) ||
            // `new Error("List it in components/dashboard/app.ts")`
            (ts.isNewExpression(node) &&
                node.expression.getText(parsed).endsWith("Error")) ||
            // `import("./markdown.tsx")`
            (ts.isCallExpression(node) &&
                node.expression.kind === ts.SyntaxKind.ImportKeyword)
        ) {
            return
        }
        if (
            ts.isJsxText(node) ||
            ts.isStringLiteralLike(node) ||
            ts.isTemplateHead(node) ||
            ts.isTemplateMiddleOrTemplateTail(node)
        ) {
            const names = codeNamedIn(node.text)
            if (names !== null) {
                const line =
                    parsed.getLineAndCharacterOfPosition(
                        node.getStart(parsed) +
                            Math.max(0, node.getText(parsed).indexOf(names))
                    ).line + 1
                const excepted = lines
                    .slice(Math.max(0, line - 4), line)
                    .some((text) => /plain-words-exception:\s*\S/.test(text))
                if (!excepted) {
                    named.push({ line, names })
                }
            }
        }
        ts.forEachChild(node, visit)
    }
    visit(parsed)
    return named
}

// Every .ts and .tsx file under a folder, its subfolders' too, but the tests
function filesUnder(folder: string): string[] {
    return readdirSync(folder, { recursive: true, encoding: "utf8" })
        .filter((name) => /\.tsx?$/.test(name) && !/\.test\./.test(name))
        .map((name) => join(folder, name))
}

// Every folder of routes whose pages are a dashboard's, as naming.test.ts
// finds them
const DASHBOARD_ROUTES = readdirSync(ROUTES, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(ROUTES, entry.name))
    .filter((folder) => {
        const route = join(folder, "route.tsx")
        return (
            existsSync(route) &&
            readFileSync(route, "utf8").includes("data-private")
        )
    })

// Every file of the dashboards
const DASHBOARD_FILES = [
    ...filesUnder(DASHBOARD),
    ...DASHBOARD_ROUTES.flatMap(filesUnder)
]
    .map((file) => relative(SOURCE, file))
    .sort()

describe("no words on the dashboards name a file of the code", () => {
    test.each(DASHBOARD_FILES)("%s", (file) => {
        expect(namedIn(readFileSync(join(SOURCE, file), "utf8"), file)).toEqual(
            []
        )
    })

    test("nor does what each area of the app is called, or covers", () => {
        expect(
            [...Object.values(AREA_TITLES), ...Object.values(AREAS)].filter(
                codeNamedIn
            )
        ).toEqual([])
    })
})

describe("the rule", () => {
    test("a file's name or a folder of the code breaks it, wherever it's written", () => {
        expect(
            namedIn(
                [
                    `<p>You're listed in backend/auth/app.ts.</p>`,
                    `<Section title="Forms" note="Each is in components/forms/." />`,
                    `const note = \`\${name} is in content/funnels.ts\``,
                    `const rows = [{ term: "Role", note: "As app.ts gives it" }]`,
                    // A component whose name has "prompt" in it is no prompt
                    `function AskPrompt() { return <p>See media.json</p> }`
                ].join("\n")
            )
        ).toEqual([
            { line: 1, names: "backend/auth/app.ts" },
            { line: 2, names: "components/forms/" },
            { line: 3, names: "content/funnels.ts" },
            { line: 4, names: "app.ts" },
            { line: 5, names: "media.json" }
        ])
    })

    test("a prompt for Claude Code, a comment, an import and an address of the site's don't", () => {
        expect(
            namedIn(
                [
                    `import { card } from "./layout.tsx"`,
                    `// The team is in backend/auth/app.ts`,
                    `const Notes = lazy(() => import("./notes.tsx"))`,
                    `<CopyPrompt prompt="Change it in backend/auth/app.ts" />`,
                    `const prompt = "Add one to content/funnels.ts"`,
                    `const NEW_FORM_PROMPT = "List it in content/forms.ts"`,
                    `throw new Error("List it in components/dashboard/app.ts")`,
                    `<Link to="/admin/website">Open /services/roofs</Link>`,
                    `<th>Source/medium</th>`
                ].join("\n")
            )
        ).toEqual([])
    })

    test("words with a reason of their own are let through", () => {
        expect(
            namedIn(
                [
                    `// plain-words-exception: the file someone uploads is named this`,
                    `const sample = "price-list.md"`
                ].join("\n")
            )
        ).toEqual([])
    })
})
