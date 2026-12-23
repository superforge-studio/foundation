import { describe, expect, test } from "vitest"
import { every, type Permissions } from "@/utilities/permissions"
import { matchItems } from "../palette/match"
import { settingsPartsIn } from "../palette/template"
import { bringBackPrompt } from "../settings/bring-back"
import {
    groupsOf,
    openedBy,
    partsShownTo,
    type SettingsPart
} from "../settings/parts"
import { settingsShownTo } from "../settings/screen"

// Settings' parts: which a role sees, in which group, and what an address
// opens. The parts here are the tests' own, as an app's might be, but for
// the ones that read the template's

const nothing = () => null

const PARTS: readonly SettingsPart[] = [
    { key: "build", group: "Add pages", area: "settings", Part: nothing },
    { key: "team", name: "Team", group: "People", area: "team", Part: nothing },
    // As an app lists one of its own, saying no more than it must
    { key: "booking-hours", area: "files", Part: nothing },
    {
        key: "pages",
        name: "Pages you can turn on",
        group: "Add pages",
        area: "settings",
        rows: "page-",
        Part: nothing
    }
]

// Someone who may read these areas and no other
function reads(...areas: (keyof Permissions)[]): Permissions {
    return {
        ...every("none"),
        ...Object.fromEntries(areas.map((area) => [area, "read"]))
    }
}

describe("the list", () => {
    test("goes group by group, each part in the order it was given", () => {
        const parts = partsShownTo(PARTS, every("write"))
        expect(
            groupsOf(parts).map(({ group, parts }) => ({
                group,
                parts: parts.map(({ name }) => name)
            }))
        ).toEqual([
            { group: "People", parts: ["Team"] },
            { group: "Your business", parts: ["Booking hours"] },
            { group: "Add pages", parts: ["Build", "Pages you can turn on"] }
        ])
        expect(parts.map(({ key }) => key)).toEqual([
            "team",
            "booking-hours",
            "build",
            "pages"
        ])
    })

    test("has only what a role may read, and no group left empty", () => {
        const parts = partsShownTo(PARTS, reads("files"))
        expect(groupsOf(parts).map(({ group }) => group)).toEqual([
            "Your business"
        ])
        expect(partsShownTo(PARTS, every("none"))).toEqual([])
    })
})

describe("an address", () => {
    const opened = (
        permissions: Permissions,
        asked: string | undefined,
        hash = ""
    ) => {
        const found = openedBy({ parts: PARTS, permissions, asked, hash })
        return found.kind === "part" ? found.part.key : found
    }

    test("opens the part it names", () => {
        expect(opened(every("write"), "team")).toBe("team")
        expect(opened(reads("files"), "booking-hours")).toBe("booking-hours")
    })

    test("that names none leaves it to the screen", () => {
        expect(opened(every("write"), undefined)).toEqual({ kind: "none" })
        expect(opened(every("write"), undefined, "elsewhere")).toEqual({
            kind: "none"
        })
    })

    test("of a row, from before each part had its own, opens the part it's in", () => {
        expect(opened(every("write"), undefined, "page-orders")).toBe("pages")
        // The part it names comes first
        expect(opened(every("write"), "team", "page-orders")).toBe("team")
    })

    test("of a part a role can't read says which, and opens no other", () => {
        expect(opened(reads("team"), "pages")).toEqual({
            kind: "not-permitted",
            name: "Pages you can turn on"
        })
        expect(opened(reads("team"), undefined, "page-orders")).toEqual({
            kind: "not-permitted",
            name: "Pages you can turn on"
        })
        expect(opened(reads("team"), "booking-hours")).toEqual({
            kind: "not-permitted",
            name: "Booking hours"
        })
    })

    test("of a part there isn't says so, and opens no other", () => {
        expect(opened(every("write"), "domains")).toEqual({ kind: "missing" })
        expect(opened(every("write"), "")).toEqual({ kind: "missing" })
    })
})

describe("this app's parts", () => {
    const parts = settingsShownTo(every("write"))

    test("each have a key of their own that an address takes as it is", () => {
        const keys = parts.map(({ key }) => key)
        expect(new Set(keys).size).toBe(keys.length)
        for (const key of keys) {
            expect(key).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
        }
    })

    test("are found in the palette by what they were called", () => {
        const found = (typed: string) =>
            matchItems(settingsPartsIn(parts, undefined), typed).map(
                ({ title }) => title
            )
        expect(found("live settings")).toEqual(["Preferences"])
        expect(found("build your dashboard")).toEqual(["Build a new page"])
    })

    test("are the team first, and the preferences for a role that reads settings", () => {
        expect(parts[0]?.key).toBe("team")
        const without = (area: keyof Permissions) =>
            settingsShownTo({ ...every("write"), [area]: "none" }).map(
                ({ key }) => key
            )
        expect(without("settings")).not.toContain("preferences")
        expect(without("settings")).not.toContain("build")
        expect(without("team")).not.toContain("team")
        expect(settingsShownTo(every("none"))).toEqual([])
    })
})

test("bringing someone back names them and the slug they had, which makes them the same person", () => {
    const prompt = bringBackPrompt({
        name: "Grace Manning",
        email: "grace@harbor.example",
        slug: "grace"
    })
    expect(prompt).toContain("Grace Manning (grace@harbor.example)")
    expect(prompt).toContain('"grace"')
    expect(prompt).toContain("source/backend/auth/app.ts")
    expect(
        bringBackPrompt({
            name: null,
            email: "grace@harbor.example",
            slug: "grace"
        })
    ).toContain("Put grace@harbor.example back")
})
