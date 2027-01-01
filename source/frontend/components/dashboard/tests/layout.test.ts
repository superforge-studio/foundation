import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test } from "vitest"
import { ListHeader, ScreenHeader } from "../layout"

// The admin's layout, kept: every file of the admin, each .tsx under
// components/dashboard/ and routes/admin/ but ../layout.tsx itself, the
// template's and an app's own alike, draws its screen's frame, its
// surfaces and its headings with ../layout.tsx's pieces, never by hand, so
// no screen drifts from the rest. A box with a border and no background
// shows the page through it beside the cards around it, and a column of
// its own has its own width, padding and gap. A file is read whether or
// not it imports the pieces, so a screen drawn by hand fails here the day
// it's written.
//
// A line the rules shouldn't hold to says why, on it or in the three lines
// above it: `layout-exception: <why>`.

const DASHBOARD = join(import.meta.dirname, "..")
const SOURCE = join(DASHBOARD, "..", "..", "..")
const ADMIN_ROUTES = join(SOURCE, "frontend", "routes", "admin")

/** What a line broke, and how to keep to the pieces instead. */
type Broken = { line: number; rule: string; fix: string }

const RULES = {
    frame: "A screen's column is Screen's, or ScreenColumn's in a detail that scrolls already: the admin's one width, padding and gap.",
    surface:
        "A box with a border needs a background, or the page shows through it beside the cards round it: put it on `card` (Card), or name the background it means, like bg-muted, bg-background, or bg-transparent for an outline.",
    card: "A card is `card` (Card), never its classes by hand, so every card has the same corner, border and background.",
    title: "A screen's title is ScreenHeader's, its one h1, the same on every screen.",
    heading:
        "A part's heading is Section's, or an h2 with `className={sectionHeading}`, the same on every part."
} as const

// The radii of a box, as against a control's or a pill's
const BOX_CORNER = /^rounded-(lg|xl|2xl|3xl)$/

/** Which rules a file's source breaks, line by line. */
function brokenIn(source: string): Broken[] {
    const lines = source.split("\n")
    const broken: Broken[] = []
    const lineOf = (index: number) => source.slice(0, index).split("\n").length
    const excepted = (line: number) =>
        lines
            .slice(Math.max(0, line - 4), line)
            .some((text) => /layout-exception:\s*\S/.test(text))
    const add = (index: number, rule: keyof typeof RULES) => {
        const line = lineOf(index)
        if (!excepted(line)) {
            broken.push({ line, rule, fix: RULES[rule] })
        }
    }

    // Every string, as a list of classes
    for (const match of source.matchAll(/"([^"\n]*)"|`([^`]*)`/g)) {
        const classes = (match[1] ?? match[2] ?? "").split(/\s+/)
        const has = (name: string) => classes.includes(name)
        const boxed =
            classes.some((name) => BOX_CORNER.test(name)) && has("border")
        if (
            has("mx-auto") &&
            classes.some((name) => name.startsWith("max-w-"))
        ) {
            add(match.index, "frame")
        }
        if (boxed && has("bg-card")) {
            add(match.index, "card")
        } else if (boxed && !classes.some((name) => name.startsWith("bg-"))) {
            add(match.index, "surface")
        }
    }

    // Headings
    for (const match of source.matchAll(/<h1[\s>]/g)) {
        add(match.index, "title")
    }
    for (const match of source.matchAll(/<h2(\s[^>]*)?>/g)) {
        if (!/className=\{sectionHeading\}/.test(match[1] ?? "")) {
            add(match.index, "heading")
        }
    }
    return broken
}

// Every .tsx file under a folder, its subfolders' too
function filesUnder(folder: string): string[] {
    return readdirSync(folder, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".tsx"))
        .map((name) => join(folder, name))
}

// Every file of the admin's, but the pieces themselves
const ADMIN_FILES = [...filesUnder(DASHBOARD), ...filesUnder(ADMIN_ROUTES)]
    .filter((file) => file !== join(DASHBOARD, "layout.tsx"))
    .map((file) => relative(SOURCE, file))
    .sort()

test("the guard reads the admin's files, the template's own screens among them", () => {
    expect(ADMIN_FILES).toEqual(
        expect.arrayContaining([
            "frontend/components/dashboard/account.tsx",
            "frontend/components/dashboard/gate.tsx",
            "frontend/components/dashboard/overview.tsx",
            "frontend/components/dashboard/overview/parts.tsx",
            "frontend/components/dashboard/settings/screen.tsx",
            "frontend/components/dashboard/shell.tsx",
            "frontend/routes/admin/account.tsx",
            "frontend/routes/admin/route.tsx"
        ])
    )
})

describe("every file of the admin keeps to the pieces", () => {
    test.each(ADMIN_FILES)("%s", (file) => {
        expect(brokenIn(readFileSync(join(SOURCE, file), "utf8"))).toEqual([])
    })
})

// What the pieces themselves keep, which no screen can put right: a title
// and what's beside it share a line, and two heads side by side end on one
describe("the heads line up", () => {
    // The classes of the one element around `words`, or of the tag given
    const classesAround = (html: string, words: string) =>
        new RegExp(`class="([^"]*)">${words}`).exec(html)?.[1]?.split(" ") ?? []
    // Tailwind's steps, in rem: `min-h-10` is 2.5
    const rem = (classes: string[], name: string) =>
        Number(
            classes.find((each) => each.startsWith(name))?.slice(name.length)
        ) / 4

    test("what's beside a screen's title is level with it, however long the line under the title", () => {
        const html = renderToStaticMarkup(
            createElement(ScreenHeader, {
                title: "Traffic",
                description: "Who came to your website, and how.",
                actions: "7 days"
            })
        )
        const actions = classesAround(html, "7 days")
        // At the top of the row, never down by the end of the description
        expect(html).toContain("items-start justify-between")
        expect(actions).toContain("items-center")
        // Centered on the title's first line, 2rem tall (`text-2xl`): taller
        // than it by as much as it reaches over it, above and below
        const reach = rem(actions, "sm:-my-")
        expect(rem(actions, "sm:min-h-") - 2 * reach).toBe(2)
    })

    // A screen says `actions={link !== null && ...}`. An empty row for it
    // kept its gap, and moved a phone's Search in from the edge
    test("nothing beside a title takes no room", () => {
        for (const Header of [ScreenHeader, ListHeader]) {
            const html = (actions?: false | null) =>
                renderToStaticMarkup(
                    createElement(Header, { title: "Reviews", actions })
                )
            expect(html(false)).toBe(html())
            expect(html(null)).toBe(html())
        }
    })

    test("a list's head with only its title is as tall as the sidebar's", () => {
        const shell = readFileSync(join(DASHBOARD, "shell.tsx"), "utf8")
        const sidebar = rem(
            /<div className="([^"]*)">\s*<BusinessMark/
                .exec(shell)?.[1]
                ?.split(" ") ?? [],
            "h-"
        )
        const html = renderToStaticMarkup(
            createElement(ListHeader, { title: "Workflows" })
        )
        // Two paddings that come to so many rem less the line under it
        const padding = Number(
            /split:py-\[calc\(\(([\d.]+)rem-1px\)\/2\)\]/.exec(html)?.[1]
        )
        const row = rem(
            /class="(flex min-h-[^"]*)"/.exec(html)?.[1]?.split(" ") ?? [],
            "min-h-"
        )
        expect(padding + row).toBe(sidebar)
    })
})

describe("the rules", () => {
    test("a box with a border and no background breaks them, as the account's logged-in browsers did", () => {
        expect(
            brokenIn(
                `<ul className="flex flex-col divide-y rounded-lg border">`
            )
        ).toEqual([{ line: 1, rule: "surface", fix: RULES.surface }])
    })

    test("a box that names its background, a control's corner and a pill keep to them", () => {
        expect(
            brokenIn(
                [
                    `<pre className="rounded-lg border bg-muted px-3 py-2.5">`,
                    `<input className="h-10 rounded-md border border-input px-2.5" />`,
                    `<span className="rounded-full border px-2.5 text-xs">`,
                    `<span className="rounded-lg border bg-transparent px-3">`
                ].join("\n")
            )
        ).toEqual([])
    })

    test("a card by hand breaks them, wherever its classes are", () => {
        expect(
            brokenIn(
                [
                    `<div className="rounded-xl border bg-card p-4">`,
                    "<div className={`min-w-0 rounded-lg border bg-card`}>"
                ].join("\n")
            ).map(({ line, rule }) => ({ line, rule }))
        ).toEqual([
            { line: 1, rule: "card" },
            { line: 2, rule: "card" }
        ])
    })

    test("a column of a screen's own breaks them", () => {
        expect(
            brokenIn(
                `<div className="mx-auto flex max-w-4xl flex-col gap-6 px-5 py-6">`
            ).map(({ rule }) => rule)
        ).toEqual(["frame"])
    })

    test("an h1 breaks them, and so does an h2 that isn't a part's", () => {
        expect(
            brokenIn(
                [
                    `<h1 className="font-semibold text-2xl">Usage</h1>`,
                    `<h2 className="font-semibold text-lg">Screens</h2>`,
                    "<h2>Team</h2>",
                    "<h2 id={heading} className={sectionHeading}>"
                ].join("\n")
            ).map(({ line, rule }) => ({ line, rule }))
        ).toEqual([
            { line: 1, rule: "title" },
            { line: 2, rule: "heading" },
            { line: 3, rule: "heading" }
        ])
    })

    test("a line that says why it's an exception, on it or just above, keeps to them", () => {
        expect(
            brokenIn(
                [
                    "// layout-exception: a group's name in the sidebar",
                    `<h2 className="text-xs">Customers</h2>`,
                    `<div className="mx-auto max-w-md"> {/* layout-exception: the login, outside the frame */}`
                ].join("\n")
            )
        ).toEqual([])
    })

    test("an exception with no reason is none", () => {
        expect(
            brokenIn(
                ["// layout-exception:", `<h2 className="text-xs">x</h2>`].join(
                    "\n"
                )
            ).map(({ rule }) => rule)
        ).toEqual(["heading"])
    })
})
