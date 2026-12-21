import { expect, test, vi } from "vitest"
import { excludePreview } from "../exclude"

test("preview waits for the cookie and preserves other parameters and fragments", async () => {
    const mark = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
    expect(
        await excludePreview("https://example.com/?tracking_exclude=0", mark)
    ).toBeNull()
    expect(mark).not.toHaveBeenCalled()
    expect(
        await excludePreview(
            "https://example.com/book?a=1&tracking_exclude=1#start",
            mark
        )
    ).toBe("https://example.com/book?a=1#start")
    expect(mark).toHaveBeenCalledTimes(2)
    await expect(
        excludePreview(
            "https://example.com/?tracking_exclude=1",
            async () => false
        )
    ).rejects.toThrow()
})
