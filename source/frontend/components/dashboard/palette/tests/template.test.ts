import { CreditCard, ReceiptText } from "lucide-react"
import { expect, test } from "vitest"
import type { Navigation } from "../../shell"
import { matchItems } from "../match"
import { screensIn } from "../template"

// The sections as the palette finds them: by name, by the other words a
// section gives, by its group's, and by its short one on a phone's tabs

const NAVIGATION: Navigation = [
    {
        sections: [
            { to: "/admin", name: "Home", icon: ReceiptText, exact: true }
        ]
    },
    {
        group: "Money",
        sections: [
            {
                to: "/admin/account",
                name: "Invoices",
                tab_name: "Bills",
                keywords: ["Payments page"],
                icon: ReceiptText
            },
            { to: "/admin/settings", name: "Payments", icon: CreditCard }
        ]
    }
]

test("a section is found by its name, its keywords, its group's name and its phone tab's", () => {
    const screens = screensIn(NAVIGATION, "/admin/account")
    const found = (typed: string) =>
        matchItems(screens, typed).map(({ title }) => title)
    expect(found("invo")).toEqual(["Invoices"])
    expect(found("bills")).toEqual(["Invoices"])
    expect(found("payments page")).toEqual(["Invoices"])
    // A name comes before another section's keywords
    expect(found("payments")).toEqual(["Payments", "Invoices"])
    expect(found("money")).toEqual(["Payments", "Invoices"])
    expect(found("home")).toEqual(["Home"])
    expect(screens.map(({ current }) => current)).toEqual([false, true, false])
})

test("a section with a short name for its tab keeps its place among its group's", () => {
    const navigation: Navigation = [
        {
            group: "Customers",
            sections: [
                {
                    to: "/admin/account",
                    name: "Conversations",
                    tab_name: "Chats",
                    icon: ReceiptText
                },
                { to: "/admin/settings", name: "Contacts", icon: CreditCard }
            ]
        }
    ]
    const found = matchItems(screensIn(navigation, "/admin"), "customers")
    expect(found.map(({ title }) => title)).toEqual([
        "Conversations",
        "Contacts"
    ])
})
