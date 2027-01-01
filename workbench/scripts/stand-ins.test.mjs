// The stand-ins check's own tests (stand-ins.mjs): CI's static checks run
// them, and `node --test workbench/scripts/stand-ins.test.mjs` runs them
// alone.
import assert from "node:assert/strict"
import { test } from "node:test"
import { keepingTheRest, wholeIn } from "./stand-ins.mjs"

const FILE = "source/backend/jobs/tests/list.test.ts"
const linesOf = (source, file = FILE) =>
    wholeIn(source, file).map(({ line }) => line)

test("refuses a file of the app's own replaced whole, however it's named", () => {
    for (const named of [
        `"../app"`,
        `"../app.ts"`,
        `"@/backend/jobs/app"`,
        `"@/backend/workflows/app-events"`,
        `"@/frontend/content/business"`,
        `import("../app")`
    ]) {
        assert.deepEqual(
            linesOf(`vi.mock(${named}, () => ({ APP_JOBS: [] }))`),
            [1],
            named
        )
    }
    assert.deepEqual(
        linesOf(
            `test("one", async () => {\n    vi.doMock("../app", async () => {\n        return { APP_JOBS: [] }\n    })\n})`
        ),
        [2]
    )
})

test("leaves one that keeps the rest, and a file that isn't the app's own", () => {
    for (const source of [
        `vi.mock("../app", async (importOriginal) => ({ ...(await importOriginal()), APP_JOBS: [] }))`,
        `vi.mock("../app", async () => ({ ...(await vi.importActual("../app")), APP_JOBS: [] }))`,
        `vi.mock("../app")`,
        `vi.mock("../list", () => ({ listJobs: () => [] }))`,
        `vi.mock("../../happ", () => ({ one: 1 }))`,
        `vi.mock("some-app", () => ({ one: 1 }))`
    ]) {
        assert.deepEqual(linesOf(source), [], source)
    }
})

test("leaves one whose reason is just above it, and only with a reason", () => {
    const whole = `vi.mock("../app", () => ({ APP_JOBS: [] }))`
    assert.deepEqual(
        linesOf(
            `// whole-stand-in: the real one loads what this test replaces,\n// and is typed as it is\n${whole}`
        ),
        []
    )
    assert.deepEqual(linesOf(`// whole-stand-in:\n${whole}`), [2])
    assert.deepEqual(
        linesOf(`// whole-stand-in: this one\n${"\n".repeat(5)}${whole}`),
        [7]
    )
})

test("makes each keep the rest, and nothing else in the file changes", () => {
    const source = `import { vi } from "vitest"
vi.mock("../app", () => ({ APP_JOBS: [] }))
vi.mock("../list", () => ({ listJobs: () => [] }))
vi.mock(import("@/backend/runs/app"), (): object => ({
    get APP_RUNS() {
        return []
    }
}))
vi.mock("@/utilities/fields/app", async () => {
    const { defineFields } = await import("@/utilities/fields/define")
    return { APP_FIELDS: defineFields([]) }
})
`
    const { fixed, left } = keepingTheRest(source, FILE)
    assert.equal(
        fixed,
        `import { vi } from "vitest"
vi.mock("../app", async (importOriginal) => ({...(await importOriginal<typeof import("../app")>()), APP_JOBS: [] }))
vi.mock("../list", () => ({ listJobs: () => [] }))
vi.mock(import("@/backend/runs/app"), async (importOriginal) => ({...(await importOriginal()),
    get APP_RUNS() {
        return []
    }
}))
vi.mock("@/utilities/fields/app", async (importOriginal) => {
    const { defineFields } = await import("@/utilities/fields/define")
    return {...(await importOriginal<typeof import("@/utilities/fields/app")>()), APP_FIELDS: defineFields([]) }
})
`
    )
    assert.deepEqual(left, [])
    assert.deepEqual(linesOf(fixed), [])
})

test("leaves one it can't change for a person, saying where", () => {
    const source = `\nvi.mock("../app", () => standIn)\nvi.mock("../app", function () { return { APP_JOBS: [] } })`
    assert.deepEqual(keepingTheRest(source, FILE), {
        fixed: source,
        left: [2, 3]
    })
})
