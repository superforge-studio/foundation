import { CreditCard, ReceiptText } from "lucide-react"
import { expect, test } from "vitest"
import type { Navigation } from "../../shell"
import { matchItems } from "../match"
import { screensIn } from "../template"

// The sections as the palette finds them: by name, by their short one on a
// phone's tabs, by the other words a section gives, and by their group's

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

test("a section is found by its name, its phone tab's, its keywords and its group's name", () => {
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
