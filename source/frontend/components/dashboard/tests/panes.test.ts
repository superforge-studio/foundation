import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import { SPLIT_REM, splits } from "../shell"

// Where `Panes` shows its list and its detail side by side: from `md`,
// where the frame has the sidebar, by the room `<main>` has, the window
// less the sidebar and a sideways iPhone's notch, once it's `SPLIT_REM`
// wide. The frame measures it, and gives code the answer with
// `usePanesSplit()` and the layout with `data-split` on `<main>`, which
// the `split:` variant in styles.css reads: one measure for both

const STYLES = join(import.meta.dirname, "..", "..", "..", "styles.css")
const SHELL = join(import.meta.dirname, "..", "shell.tsx")

// A rem, as every browser has it unless the page sets its own
const REM = 16

// Tailwind's `md`, from which the frame has the sidebar
const MD = 768

// Whether `Panes` splits in a window `width` pixels wide: `<main>` is the
// window, less the sidebar from `md`, 15rem and the notch's inset on the
// left, and less the inset on the right, which `<main>` pads by
function splitsIn(width: number, notch = 0) {
    const wide = width >= MD
    const sidebar = wide ? 15 * REM : 0
    return splits({ wide, width: width - sidebar - 2 * notch, rem: REM })
}

test("`split:` reads the `data-split` the frame sets as it measures `<main>`", () => {
    const styles = readFileSync(STYLES, "utf8")
    expect(styles).toContain("@custom-variant split (&:where([data-split] *));")
    const shell = readFileSync(SHELL, "utf8")
    expect(shell).toContain('toggleAttribute("data-split", room)')
})

test("the frame is no container, so a screen's `@md:` never measures `<main>`", () => {
    // A container query with no name, `@md:`, measures the nearest
    // container: a screen's own, or none. Were `<main>` one, a part that
    // has none of its own would lay out by the whole screen's width
    const shell = readFileSync(SHELL, "utf8")
    expect(shell).not.toContain("@container")
})

test("a computer's window splits, and so does an iPad held sideways", () => {
    expect(splitsIn(1280)).toBe(true)
    expect(splitsIn(1024)).toBe(true)
    expect(splitsIn(1180)).toBe(true)
})

test("a phone held sideways and an upright iPad show one pane at a time, with the sidebar", () => {
    // An iPhone 13 to 16, not a Max or Plus, sideways: 844 to 874 pixels,
    // with the notch's inset, about 47 to 62, on each side
    expect(splitsIn(844, 47)).toBe(false)
    expect(splitsIn(874, 62)).toBe(false)
    // A Max sideways
    expect(splitsIn(932, 59)).toBe(false)
    // An iPad upright, the 10th generation's and the 11-inch
    expect(splitsIn(768)).toBe(false)
    expect(splitsIn(834)).toBe(false)
})

test("below `md`, with a phone's tabs, it's one at a time however wide `<main>` is", () => {
    // An iPad mini upright: 744 pixels, no sidebar, `<main>` past 46rem
    expect(744).toBeGreaterThan(SPLIT_REM * REM)
    expect(splitsIn(744)).toBe(false)
    expect(splitsIn(390)).toBe(false)
})

test("it splits from the width, not after it", () => {
    expect(splits({ wide: true, width: SPLIT_REM * REM, rem: REM })).toBe(true)
    expect(splits({ wide: true, width: SPLIT_REM * REM - 0.5, rem: REM })).toBe(
        false
    )
})
