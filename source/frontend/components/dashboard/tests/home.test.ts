import { expect, test } from "vitest"
import { homeOf } from "../shell"

// Where a dashboard opens in its home's place: the section marked `home`

test("a dashboard with no section marked home has none, so the admin opens on the Overview", () => {
    expect(
        homeOf([
            { sections: [{ to: "/admin", exact: true }] },
            { group: "Customers", sections: [{ to: "/admin/contacts" }] }
        ])
    ).toBeUndefined()
})

test("the home is the section marked so, in whichever group", () => {
    expect(
        homeOf([
            { group: "Customers", sections: [{ to: "/admin/contacts" }] },
            {
                group: "Work",
                sections: [
                    { to: "/admin/tasks" },
                    { to: "/admin/today", home: true }
                ]
            }
        ])
    ).toBe("/admin/today")
})

test("of two marked home, the first in the sidebar's order is it", () => {
    expect(
        homeOf([
            {
                sections: [
                    { to: "/admin/inbox", home: true },
                    { to: "/admin/today", home: true }
                ]
            }
        ])
    ).toBe("/admin/inbox")
})
