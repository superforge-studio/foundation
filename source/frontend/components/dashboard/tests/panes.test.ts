import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import { SPLIT_REM, splits } from "../shell"

// Where `Panes` shows its list and its detail side by side: by the room
// `<main>` has, the window less the sidebar and a sideways iPhone's notch,
// once it's `SPLIT_REM` wide. The layout says it with `split:`, a variant
// in styles.css, and code with `usePanesSplit()`, which measures `<main>`
// against `SPLIT_REM`: the two must be the same width

const STYLES = join(import.meta.dirname, "..", "..", "..", "styles.css")

// A rem, as every browser has it unless the page sets its own
const REM = 16

// How wide `<main>` is in a window `width` pixels wide: the window, less
// the sidebar from 768 pixels, 15rem and the notch's inset on the left,
// and less the inset on the right, which `<main>` pads by
function mainIn(width: number, notch = 0) {
    const sidebar = width >= 768 ? 15 * REM : 0
    return width - sidebar - 2 * notch
}

test("the `split:` variant is the width `usePanesSplit` measures against", () => {
    const variant = readFileSync(STYLES, "utf8").match(
        /@custom-variant split \(@container main \(width >= (\d+(?:\.\d+)?)rem\)\);/
    )
    expect(variant?.[1]).toBe(String(SPLIT_REM))
})

test("a computer's window splits, and so does an iPad held sideways", () => {
    expect(splits(mainIn(1280), REM)).toBe(true)
    expect(splits(mainIn(1024), REM)).toBe(true)
    expect(splits(mainIn(1180), REM)).toBe(true)
})

test("a phone held sideways and an upright iPad show one pane at a time, with the sidebar", () => {
    // An iPhone 13 to 16, not a Max or Plus, sideways: 844 to 874 pixels,
    // with the notch's inset, about 47 to 62, on each side
    expect(splits(mainIn(844, 47), REM)).toBe(false)
    expect(splits(mainIn(874, 62), REM)).toBe(false)
    // A Max sideways
    expect(splits(mainIn(932, 59), REM)).toBe(false)
    // An iPad upright, the smallest and the 11-inch
    expect(splits(mainIn(768), REM)).toBe(false)
    expect(splits(mainIn(834), REM)).toBe(false)
})

test("it splits from the width, not after it", () => {
    expect(splits(SPLIT_REM * REM, REM)).toBe(true)
    expect(splits(SPLIT_REM * REM - 0.5, REM)).toBe(false)
})
