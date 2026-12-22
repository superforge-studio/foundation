import type { ComponentType } from "react"
import { expect, test } from "vitest"
import { every, granted } from "@/utilities/permissions"
import { isEmpty, type Overview, overviewFor } from "../overview/parts"

// What of the Overview each role sees: what it may read, and nothing else

const Nothing: ComponentType = () => null

const OVERVIEW: Overview = {
    numbers: [
        { key: "runs", area: "workflows", Tile: Nothing },
        { key: "files", area: "files", Tile: Nothing }
    ],
    main: [{ key: "runs", area: "workflows", Part: Nothing }],
    side: [{ key: "news", Part: Nothing }]
}

function keysOf({ numbers, main, side }: Overview) {
    return [numbers, main, side].map((list) => list.map(({ key }) => key))
}

test("a role sees the numbers and parts whose area it may read, in their order", () => {
    expect(keysOf(overviewFor(OVERVIEW, every("read")))).toEqual([
        ["runs", "files"],
        ["runs"],
        ["news"]
    ])
    expect(keysOf(overviewFor(OVERVIEW, granted({ files: "read" })))).toEqual([
        ["files"],
        [],
        ["news"]
    ])
})

test("a part with no area is everyone's", () => {
    expect(keysOf(overviewFor(OVERVIEW, every("none")))).toEqual([
        [],
        [],
        ["news"]
    ])
})

test("an Overview is empty only with nothing in any list", () => {
    expect(isEmpty({ numbers: [], main: [], side: [] })).toBe(true)
    expect(isEmpty(OVERVIEW)).toBe(false)
    expect(isEmpty(overviewFor(OVERVIEW, every("none")))).toBe(false)
})
