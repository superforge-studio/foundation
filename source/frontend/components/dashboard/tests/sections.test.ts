import { ContactRound, Download, Tags, Upload } from "lucide-react"
import { expect, test } from "vitest"
import { every } from "@/utilities/permissions"
import { scrolledToShow } from "../sections-box"
import { type Navigation, sectionAt, shownTo } from "../shell"

// A group that's closed until it's opened, and the box the sections scroll
// in

const NAVIGATION: Navigation = [
    {
        group: "Customers",
        sections: [
            { to: "/admin/account", name: "Contacts", icon: ContactRound }
        ]
    },
    {
        group: "More tools",
        collapsed: true,
        sections: [
            { to: "/admin", name: "Home", icon: Tags, exact: true },
            {
                to: "/admin/settings",
                name: "Imports",
                icon: Download,
                area: "files"
            },
            { to: "/login", name: "Exports", icon: Upload }
        ]
    }
]

const EVERYTHING = every("write")

test("a closed group stays closed as a role's sections are picked out", () => {
    expect(
        shownTo(NAVIGATION, { ...EVERYTHING, files: "none" }).map(
            ({ group, collapsed, sections }) => ({
                group,
                collapsed,
                names: sections.map(({ name }) => name)
            })
        )
    ).toEqual([
        { group: "Customers", collapsed: undefined, names: ["Contacts"] },
        { group: "More tools", collapsed: true, names: ["Home", "Exports"] }
    ])
})

test("a closed group keeps every page a role may read, which the palette lists", () => {
    expect(
        shownTo(NAVIGATION, EVERYTHING).flatMap(({ sections }) =>
            sections.map(({ name }) => name)
        )
    ).toEqual(["Contacts", "Home", "Imports", "Exports"])
})

test("the section a page is in is the one at its address or above it, or none", () => {
    const sections = NAVIGATION[1]?.sections ?? []
    expect(sectionAt(sections, "/admin/settings")).toBe("/admin/settings")
    expect(sectionAt(sections, "/admin/settings/one")).toBe("/admin/settings")
    expect(sectionAt(sections, "/admin")).toBe("/admin")
    expect(sectionAt(sections, "/admin/account")).toBeUndefined()
})

// A box 500 pixels tall, with 40 kept clear at each edge
function scrolled(top: number, bottom: number, from: number) {
    return scrolledToShow({
        top,
        bottom,
        scrolled: from,
        height: 500,
        clear: 40
    })
}

test("the box scrolls no further than it must to show a page's section", () => {
    // Below the edge, and half under the fade
    expect(scrolled(700, 732, 0)).toBe(272)
    expect(scrolled(450, 482, 0)).toBe(22)
    // Above the edge, and at the top
    expect(scrolled(200, 232, 600)).toBe(160)
    expect(scrolled(16, 48, 600)).toBe(0)
})

test("the box stays where it is when the section is already in view", () => {
    expect(scrolled(100, 132, 0)).toBe(0)
    expect(scrolled(300, 332, 150)).toBe(150)
})

test("a group taller than the box shows its name, not its end", () => {
    expect(scrolled(400, 1200, 0)).toBe(360)
})
