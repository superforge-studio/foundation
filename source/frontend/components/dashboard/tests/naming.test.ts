import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import ts from "typescript"
import { describe, expect, test } from "vitest"

// Every clickable on the dashboards has a name: each button, link, menu's
// item, tab, switch and checkbox, and anything else with an `onClick`, in
// every .tsx under components/dashboard/ and under every folder of routes
// whose route.tsx wraps its pages in `data-private`, as the admin's does,
// carries a `data-track`, `<screen>-<action>` in kebab case, like
// `settings-add-person`. The pages' script counts a click by that name
// (frontend/visitors/), so a report can tell one button from another, where
// without it every one is only `button`. A component that draws a button
// from its props takes a required `track` and passes it on as
// `data-track={track}`, which TypeScript holds its every use to.
//
// A clickable the rule shouldn't hold to says why, on its line or in the
// three lines above it: `naming-exception: <why>`.

const DASHBOARD = join(import.meta.dirname, "..")
const SOURCE = join(DASHBOARD, "..", "..", "..")
const ROUTES = join(SOURCE, "frontend", "routes")

/**
 * A click's name: `<screen>-<action>`, lowercase words joined by hyphens,
 * two at least, at most 64 characters, as the server takes an event's.
 */
const CLICK_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/

// What's drawn as something to click: the elements the pages' script
// counts a click on (frontend/visitors/browser.ts's CLICKABLE), as the
// primitives (components/primitives/) and Base UI's parts draw them
const CLICKABLE_TAGS = new Set([
    "a",
    "button",
    "Button",
    "Link",
    "DialogTrigger",
    "DialogClose",
    "SheetTrigger",
    "SheetClose",
    "PopoverTrigger",
    "PopoverClose",
    "DropdownMenuTrigger",
    "DropdownMenuItem",
    "DropdownMenuCheckboxItem",
    "DropdownMenuRadioItem",
    "DropdownMenuSubTrigger",
    "TabsTrigger",
    "Switch",
    "Checkbox",
    "RadioGroupItem",
    "SelectItem",
    "Toggle",
    "ToggleGroupItem",
    "AlertDialogTrigger",
    "AlertDialogAction",
    "AlertDialogCancel",
    "CollapsibleTrigger",
    "AccordionTrigger"
])

// Base UI's parts, by the last of their names, like `Menu.Item`
const CLICKABLE_PARTS = new Set([
    "Trigger",
    "Close",
    "Item",
    "CheckboxItem",
    "RadioItem",
    "SubmenuTrigger",
    "Tab"
])

// The roles the pages' script counts a click on
const CLICKABLE_ROLES = new Set([
    "button",
    "link",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "tab",
    "option",
    "switch",
    "checkbox"
])

// A form's fields, which take the focus rather than a click
const FIELD_TAGS = new Set(["input", "textarea", "select", "label"])

/** A clickable without a name, or with one that isn't `<screen>-<action>`. */
type Unnamed = { line: number; tag: string; problem: string }

type Clickable = {
    node: ts.JsxOpeningLikeElement
    tag: string
    // Its `data-track`: a name written out, one worked out in code, or none
    name: { kind: "written"; text: string } | { kind: "worked-out" } | null
    // What it's drawn as, through Base UI's `render`, when that's clickable
    rendered: Clickable | null
    // What it's the `render` of, when it is
    renders: Clickable | null
}

function attributeOf(node: ts.JsxOpeningLikeElement, name: string) {
    for (const property of node.attributes.properties) {
        if (ts.isJsxAttribute(property) && property.name.getText() === name) {
            return property
        }
    }
    return null
}

// An element's `data-track`, read off its source
function nameOf(node: ts.JsxOpeningLikeElement): Clickable["name"] {
    const attribute = attributeOf(node, "data-track")
    const value = attribute?.initializer
    if (value === undefined) {
        return null
    } else if (ts.isStringLiteral(value)) {
        return { kind: "written", text: value.text }
    } else if (
        ts.isJsxExpression(value) &&
        value.expression !== undefined &&
        (ts.isStringLiteral(value.expression) ||
            ts.isNoSubstitutionTemplateLiteral(value.expression))
    ) {
        return { kind: "written", text: value.expression.text }
    } else if (ts.isJsxExpression(value) && value.expression !== undefined) {
        return { kind: "worked-out" }
    } else {
        return null
    }
}

// Whether an element is drawn as something to click
function isClickable(node: ts.JsxOpeningLikeElement) {
    const tag = node.tagName.getText()
    const last = tag.split(".").at(-1) ?? tag
    const role = attributeOf(node, "role")?.initializer
    const intrinsic = /^[a-z]/.test(tag)
    return (
        CLICKABLE_TAGS.has(tag) ||
        (tag.includes(".") && CLICKABLE_PARTS.has(last)) ||
        (role !== undefined &&
            ts.isStringLiteral(role) &&
            CLICKABLE_ROLES.has(role.text)) ||
        (intrinsic &&
            !FIELD_TAGS.has(tag) &&
            attributeOf(node, "onClick") !== null)
    )
}

/** Each clickable in a file's source without a name, line by line. */
function unnamedIn(source: string, file = "screen.tsx"): Unnamed[] {
    const parsed = ts.createSourceFile(
        file,
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
    )
    const lines = source.split("\n")
    const lineOf = (node: ts.Node) =>
        parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1
    const excepted = (line: number) =>
        lines
            .slice(Math.max(0, line - 4), line)
            .some((text) => /naming-exception:\s*\S/.test(text))

    const clickables: Clickable[] = []
    // Each element, with the clickable it's the `render` of, if any
    function visit(node: ts.Node, rendering: Clickable | null) {
        if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
            const opening = ts.isJsxElement(node) ? node.openingElement : node
            let clickable: Clickable | null = null
            if (isClickable(opening)) {
                clickable = {
                    node: opening,
                    tag: opening.tagName.getText(),
                    name: nameOf(opening),
                    rendered: null,
                    renders: rendering
                }
                if (rendering !== null) {
                    rendering.rendered = clickable
                }
                clickables.push(clickable)
            }
            // Its `render`'s element draws it, so a name on either is its
            const render = attributeOf(opening, "render")?.initializer
            if (render !== undefined) {
                visit(render, clickable)
            }
            for (const property of opening.attributes.properties) {
                if (property.getText().startsWith("render=")) {
                    continue
                }
                ts.forEachChild(property, (child) => visit(child, null))
            }
            if (ts.isJsxElement(node)) {
                for (const child of node.children) {
                    visit(child, null)
                }
            }
            return
        }
        // A `render`'s braces pass it on to the element inside them
        const passing =
            ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)
        ts.forEachChild(node, (child) =>
            visit(child, passing ? rendering : null)
        )
    }
    visit(parsed, null)

    const unnamed: Unnamed[] = []
    for (const clickable of clickables) {
        const line = lineOf(clickable.node)
        // One drawn for the element it's the `render` of is reported as it
        if (clickable.renders !== null || excepted(line)) {
            continue
        }
        const names = [clickable, clickable.rendered].flatMap((each) =>
            each === null || each.name === null ? [] : [each.name]
        )
        const written = names.flatMap((name) =>
            name.kind === "written" ? [name.text] : []
        )[0]
        if (names.length === 0) {
            unnamed.push({ line, tag: clickable.tag, problem: "no data-track" })
        } else if (
            written !== undefined &&
            (!CLICK_NAME.test(written) || written.length > 64)
        ) {
            unnamed.push({
                line,
                tag: clickable.tag,
                problem: `"${written}" isn't <screen>-<action> in kebab case`
            })
        }
    }
    return unnamed
}

// Every .tsx file under a folder, its subfolders' too
function filesUnder(folder: string): string[] {
    return readdirSync(folder, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".tsx"))
        .map((name) => join(folder, name))
}

// Every folder of routes whose pages are a dashboard's: its route.tsx
// wraps them in `data-private`, as the admin's does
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

/** Every file of the dashboards, the template's and an app's own alike. */
const DASHBOARD_FILES = [
    ...filesUnder(DASHBOARD),
    ...DASHBOARD_ROUTES.flatMap(filesUnder)
]
    .map((file) => relative(SOURCE, file))
    .sort()

test("the guard reads every file of the dashboards, the admin's routes among them", () => {
    expect(DASHBOARD_FILES).toEqual(
        expect.arrayContaining([
            "frontend/components/dashboard/account.tsx",
            "frontend/components/dashboard/shell.tsx",
            "frontend/components/dashboard/settings/team.tsx",
            "frontend/routes/admin/route.tsx"
        ])
    )
})

describe("every clickable on the dashboards has a name", () => {
    test.each(DASHBOARD_FILES)("%s", (file) => {
        expect(
            unnamedIn(readFileSync(join(SOURCE, file), "utf8"), file)
        ).toEqual([])
    })
})

describe("the rule", () => {
    test("a button, a link and a menu's item without a name break it", () => {
        expect(
            unnamedIn(
                [
                    `<Button onClick={send}>Send</Button>`,
                    `<Link to="/admin/inbox">Inbox</Link>`,
                    `<DropdownMenuItem onClick={archive}>Archive</DropdownMenuItem>`,
                    `<Menu.Item>Archive</Menu.Item>`,
                    `<div role="tab">Notes</div>`,
                    `<li onClick={open}>Ada</li>`
                ].join("\n")
            ).map(({ line, tag }) => ({ line, tag }))
        ).toEqual([
            { line: 1, tag: "Button" },
            { line: 2, tag: "Link" },
            { line: 3, tag: "DropdownMenuItem" },
            { line: 4, tag: "Menu.Item" },
            { line: 5, tag: "div" },
            { line: 6, tag: "li" }
        ])
    })

    test("a name written out is <screen>-<action>, and one worked out in code is taken", () => {
        expect(
            unnamedIn(
                [
                    `<Button data-track="needs-send">Send</Button>`,
                    `<Button data-track={"needs-redraft"}>Redraft</Button>`,
                    `<Link data-track={\`contacts-tab-\${tab}\`} to={to} />`,
                    `<Button data-track={track}>Copy</Button>`,
                    `<button data-track="send">Send</button>`,
                    `<button data-track="Needs_Send">Send</button>`
                ].join("\n")
            ).map(({ line, problem }) => ({ line, problem }))
        ).toEqual([
            {
                line: 5,
                problem: `"send" isn't <screen>-<action> in kebab case`
            },
            {
                line: 6,
                problem: `"Needs_Send" isn't <screen>-<action> in kebab case`
            }
        ])
    })

    test("a trigger drawn as a button is named on either, once", () => {
        expect(
            unnamedIn(
                [
                    `<DropdownMenuTrigger render={<Button variant="ghost" />}>More</DropdownMenuTrigger>`,
                    `<DialogTrigger data-track="notes-add" render={<Button />}>Add</DialogTrigger>`,
                    `<SheetTrigger render={<Button data-track="phone-more" />}>More</SheetTrigger>`
                ].join("\n")
            ).map(({ line, tag }) => ({ line, tag }))
        ).toEqual([{ line: 1, tag: "DropdownMenuTrigger" }])
    })

    test("a field, a plain element and a form aren't clickables", () => {
        expect(
            unnamedIn(
                [
                    `<input onClick={select} />`,
                    `<label onClick={focus}>Name</label>`,
                    `<form onSubmit={save}><Input name="email" /></form>`,
                    `<div className="flex">Ada</div>`
                ].join("\n")
            )
        ).toEqual([])
    })

    test("a line that says why it's an exception, on it or just above, keeps to it", () => {
        expect(
            unnamedIn(
                [
                    "// naming-exception: the toolbar's, which the script never counts",
                    `<button onClick={pick}>Pick</button>`,
                    `<Button>Go</Button> {/* naming-exception: a demo in the README */}`
                ].join("\n")
            )
        ).toEqual([])
        expect(
            unnamedIn(
                ["// naming-exception:", "<button>Go</button>"].join("\n")
            )
        ).toHaveLength(1)
    })
})
