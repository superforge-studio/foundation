import {
    createMemoryHistory,
    createRootRoute,
    createRouter,
    RouterProvider
} from "@tanstack/react-router"
import { FolderOpen, MessagesSquare } from "lucide-react"
import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { expect, test } from "vitest"
import { isAt, PhoneTabs, phoneTabs } from "../phone"
import type { Section } from "../shell"

// Which sections a phone's tabs hold, what each is called there, and which
// address is whose

// A dashboard's sections by name, the ones marked for a phone among them
function section(name: string, phone = false): { name: string; phone?: true } {
    if (phone) {
        return { name, phone: true }
    } else {
        return { name }
    }
}
function names(sections: readonly { name: string }[]) {
    return sections.map(({ name }) => name)
}

test("the tabs are the sections marked for a phone, in the sidebar's order across its groups", () => {
    const navigation = [
        { sections: [section("Overview"), section("Today", true)] },
        {
            group: "Customers",
            sections: [section("Contacts"), section("Conversations", true)]
        },
        { group: "Work", sections: [section("Needs you", true)] }
    ]
    expect(names(phoneTabs(navigation))).toEqual([
        "Today",
        "Conversations",
        "Needs you"
    ])
})

test("a phone holds four tabs at most, the first four marked", () => {
    const navigation = [
        {
            sections: ["One", "Two", "Three", "Four", "Five"].map((name) =>
                section(name, true)
            )
        }
    ]
    expect(names(phoneTabs(navigation))).toEqual([
        "One",
        "Two",
        "Three",
        "Four"
    ])
})

test("with none marked, the tabs are the first three sections", () => {
    const navigation = [
        { sections: [section("Overview")] },
        {
            group: "Customers",
            sections: [section("Contacts"), section("Orders")]
        },
        { group: "Work", sections: [section("Tasks")] }
    ]
    expect(names(phoneTabs(navigation))).toEqual([
        "Overview",
        "Contacts",
        "Orders"
    ])
})

test("a dashboard with a single section has it alone, before More", () => {
    expect(names(phoneTabs([{ sections: [section("Overview")] }]))).toEqual([
        "Overview"
    ])
})

test("a tab shows its section's short name for a tab, and its own name without one", async () => {
    const tabs: Section[] = [
        {
            to: "/admin",
            name: "Conversations",
            tab_name: "Chats",
            icon: MessagesSquare
        },
        { to: "/admin/settings", name: "Files", icon: FolderOpen }
    ]
    const router = createRouter({
        routeTree: createRootRoute({
            component: () =>
                createElement(PhoneTabs, {
                    tabs,
                    pathname: "/admin",
                    sections: () => null,
                    foot: () => null
                })
        }),
        history: createMemoryHistory({ initialEntries: ["/"] })
    })
    await router.load()
    const words = renderToString(createElement(RouterProvider, { router }))
        .replaceAll(/<[^>]*>/g, " ")
        .split(/\s+/)
        .filter((word) => word !== "")
    expect(words).toEqual(["Chats", "Files", "More"])
})

test("an address is a section's at it and under it, segment by segment", () => {
    const contacts = { to: "/admin/contacts" }
    expect(isAt(contacts, "/admin/contacts")).toBe(true)
    expect(isAt(contacts, "/admin/contacts/")).toBe(true)
    expect(isAt(contacts, "/admin/contacts/new")).toBe(true)
    expect(isAt(contacts, "/admin/contacts-old")).toBe(false)
    expect(isAt(contacts, "/admin")).toBe(false)
})

test("an exact section's address is only its own, so the home isn't current under every other", () => {
    const overview = { to: "/admin", exact: true }
    expect(isAt(overview, "/admin")).toBe(true)
    expect(isAt(overview, "/admin/")).toBe(true)
    expect(isAt(overview, "/admin/contacts")).toBe(false)
})
