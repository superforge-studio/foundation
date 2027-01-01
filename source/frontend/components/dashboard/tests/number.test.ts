import { expect, test, vi } from "vitest"
import { saveNumber } from "../settings/number"

test.each([
    ["90", 90],
    [" 0 ", 0],
    ["0.5", 0.5],
    ["-5", -5]
] as const)("saves %s as a number, not as text", (text, expected) => {
    const save = vi.fn()
    expect(saveNumber(text, save)).toBeNull()
    expect(save).toHaveBeenCalledExactlyOnceWith(expected)
})

test.each(["", "ninety", "1,000", "1e3", "0x10", "90 days", "9".repeat(400)])(
    "leaves %j in the box, with what to write",
    (text) => {
        const save = vi.fn()
        expect(saveNumber(text, save)).toContain("like 90")
        expect(save).not.toHaveBeenCalled()
    }
)
