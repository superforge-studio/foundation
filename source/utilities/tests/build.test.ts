import { describe, expect, test } from "vitest"
import { isNewerBuild } from "../build"

// Which build is newer, so a page left open across a deploy knows the
// server's is, and not the other way round while two deployments serve

// Two builds a minute apart, named as vite.config.ts names them
const EARLIER = new Date("2026-12-15T09:00:00Z").getTime().toString(36)
const LATER = new Date("2026-12-15T09:01:00Z").getTime().toString(36)

describe("a build heard from the server", () => {
    test("is newer when it was built after this page's", () => {
        expect(isNewerBuild(LATER, EARLIER)).toBe(true)
    })

    test("isn't when it's this page's own", () => {
        expect(isNewerBuild(EARLIER, EARLIER)).toBe(false)
    })

    test("isn't when it's older, from the deployment being replaced", () => {
        expect(isNewerBuild(EARLIER, LATER)).toBe(false)
    })

    test("isn't when it isn't a build's name", () => {
        for (const heard of [
            "",
            "not a build",
            "Mj4KX0",
            "-1",
            "zzzzzzzzzzzzz"
        ]) {
            expect(isNewerBuild(heard, EARLIER)).toBe(false)
        }
    })

    test("isn't when this page has no build of its own", () => {
        expect(isNewerBuild(LATER, null)).toBe(false)
    })
})
