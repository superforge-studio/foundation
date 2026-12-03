import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, test } from "vitest"

// The admin's layout, kept: every file of the admin that draws with
// ../layout.tsx's pieces draws its screen's frame, its surfaces and its
// headings with them, never by hand, so no screen drifts from the rest. A
// box with a border and no background shows the page through it beside
// the cards around it, and a column of its own has its own width, padding
// and gap. A file the pieces don't reach yet, like a screen written
// before them, isn't read: it is once it imports them.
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

// The files the pieces reach: each that imports ../layout.tsx, but it
const ON_THE_PIECES = [...filesUnder(DASHBOARD), ...filesUnder(ADMIN_ROUTES)]
    .filter((file) => file !== join(DASHBOARD, "layout.tsx"))
    .filter((file) =>
        /from "(\.\.?\/)+layout"|from "@\/frontend\/components\/dashboard\/layout"/.test(
            readFileSync(file, "utf8")
        )
    )
    .map((file) => relative(SOURCE, file))
    .sort()

test("the template's own screens are on the pieces", () => {
    expect(ON_THE_PIECES).toEqual(
        expect.arrayContaining([
            "frontend/components/dashboard/account.tsx",
            "frontend/components/dashboard/overview.tsx",
            "frontend/components/dashboard/settings/screen.tsx",
            "frontend/components/dashboard/shell.tsx",
            "frontend/routes/admin/account.tsx"
        ])
    )
})

describe("every file on the pieces keeps to them", () => {
    test.each(ON_THE_PIECES)("%s", (file) => {
        expect(brokenIn(readFileSync(join(SOURCE, file), "utf8"))).toEqual([])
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
