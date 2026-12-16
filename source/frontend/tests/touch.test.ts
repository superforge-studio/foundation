import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"

// Sizes for a finger go by the pointer, not the window's width. Held
// sideways, an iPhone is 844 to 932 pixels wide, past `md`, so anything
// keyed to the width gave it a computer's sizes: a field's 14px text, which
// iOS zooms the page into when it's tapped (it zooms into any field under
// 16px), and 32px buttons. A touch screen is `pointer-coarse:`, whatever
// its width (workbench/designing.md, "Touch").
//
// shadcn's own primitives key both to `md`, so adding or re-adding one
// with shadcn's CLI brings the width back. This holds the primitives to it.

const PRIMITIVES = join(import.meta.dirname, "..", "components", "primitives")

const files = readdirSync(PRIMITIVES)
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => ({
        name,
        source: readFileSync(join(PRIMITIVES, name), "utf8")
    }))

test.each(["input.tsx", "textarea.tsx"])(
    "%s's text is 16px on a touch screen, so iOS doesn't zoom into it",
    (name) => {
        const source = files.find((file) => file.name === name)?.source
        expect(source).toContain("pointer-coarse:text-base")
    }
)

test("no primitive keys a size to the window's width", () => {
    const keyed = files.flatMap(({ name, source }) =>
        [
            ...source.matchAll(
                /(?<![\w-])(?:max-)?(?:sm|md|lg):(?:text-(?:xs|sm)|(?:after:)?(?:h|size|min-h|px|py|inset|-inset)-[\w.[\]-]+|after:absolute)/g
            )
        ].map(
            (match) =>
                `${name}: ${match[0]}, which a touch screen keys with pointer-coarse: instead`
        )
    )
    expect(keyed).toEqual([])
})
