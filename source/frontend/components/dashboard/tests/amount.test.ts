import { expect, test, vi } from "vitest"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { setting_changes } from "@/database/schema"
import { saveAmount } from "../settings/amount"

test.each([
    ["5", 5],
    ["5.00", 5],
    ["  $1,200.25  ", 1200.25],
    ["$ 12,345,678", 12345678],
    [".50", 0.5],
    ["0.002", 0.002],
    ["0", 0]
] as const)("saves %s in dollars", (text, expected) => {
    const save = vi.fn()
    expect(saveAmount(text, save)).toBeNull()
    expect(save).toHaveBeenCalledExactlyOnceWith(expected)
})

test("an ambiguous amount leaves the last approved limit and its history intact", async () => {
    const api = await testApi()
    const { cookie } = await logInAs(api, "owner@example.com")
    const key = "job_approval_limit"
    const saved = api.variables.live_settings
    expect(saved.get(key)).toBe(5)

    const save = vi.fn(async (value: number) => {
        const changed = await api.client.api.settings[":key"].$put(
            { param: { key }, json: { value, note: "" } },
            { headers: { cookie } }
        )
        expect(changed.status).toBe(200)
    })
    expect(saveAmount("$12.50", save)).toBeNull()
    await save.mock.results[0]?.value
    for (const text of [
        "5,00",
        "$1,20.50",
        "1.200,00",
        "5 00",
        "5$0",
        "-1",
        "5e2",
        "",
        "$"
    ]) {
        expect(saveAmount(text, save)).toContain("enter 5.00 with a period")
    }
    expect(save).toHaveBeenCalledOnce()
    expect(
        await api.database
            .select({ value: setting_changes.value })
            .from(setting_changes)
    ).toEqual([{ value: 12.5 }])
    await saved.read(api.database)
    expect(saved.get(key)).toBe(12.5)
})
