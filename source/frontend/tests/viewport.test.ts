import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"

// The viewport every page shares (routes/__root.tsx) lets the page reach a
// phone's edges, `viewport-fit=cover`. Without it every
// `env(safe-area-inset-*)` is 0, so what pads itself by one pads by
// nothing, and in an app installed to an iPhone's Home Screen, where the
// page runs to the bottom of the screen anyway, the dashboard's tabs sit
// under the home indicator with their names cut off (styles.css, "Safe
// areas").

const ROOT = join(import.meta.dirname, "..", "routes", "__root.tsx")

test("the viewport reaches a phone's edges, so the safe-area insets have values", () => {
    const viewport = readFileSync(ROOT, "utf8").match(
        /name: "viewport",\s*content:\s*"([^"]*)"/
    )
    expect(viewport?.[1]).toContain("viewport-fit=cover")
})
