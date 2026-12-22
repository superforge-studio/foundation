import { expect, test } from "vitest"
import { ADMIN_NAVIGATION } from "../navigation"
import { suggestionsWith } from "../overview/building"

// What "Build your dashboard" suggests: only what the app has no page for

const names = (pages: readonly string[]) =>
    suggestionsWith((address) => pages.includes(address)).map(
        ({ name }) => name
    )

// An app's own sidebar may show these, and then neither is ever suggested
const shown = ADMIN_NAVIGATION.flatMap(({ sections }) =>
    sections.map(({ area }) => area)
)

test.skipIf(shown.includes("files"))(
    "a page the app doesn't have is suggested",
    () => {
        expect(names([])).toContain("Files")
    }
)

test("a page the app has isn't suggested, in the sidebar or not", () => {
    const suggested = names(["/admin/files", "/admin/workflows"])
    expect(suggested).not.toContain("Files")
    expect(suggested).not.toContain("Workflows")
})
