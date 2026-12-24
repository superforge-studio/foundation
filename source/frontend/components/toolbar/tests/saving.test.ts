import { expect, test, vi } from "vitest"
import { commentSave } from "../saving"

test("another pick, Escape and a second Save cannot replace a slow comment or send it twice", async () => {
    const show = vi.fn()
    const save = commentSave(show)
    let finish: () => void = () => {
        throw new Error("No save started")
    }
    const send = vi.fn(
        () =>
            new Promise<void>((resolve) => {
                finish = resolve
            })
    )
    const pick = vi.fn()
    const close = vi.fn()
    const first = save.submit(send)
    save.whileIdle(pick)
    save.whileIdle(close)
    await save.submit(send)
    expect(show).toHaveBeenCalledExactlyOnceWith(true)
    expect(send).toHaveBeenCalledOnce()
    expect(pick).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    finish()
    await first
    expect(show).toHaveBeenLastCalledWith(false)
    save.whileIdle(pick)
    expect(pick).toHaveBeenCalledOnce()
})

test("after a failed save the same text can move to another element, be edited and retry once", async () => {
    const save = commentSave(vi.fn())
    let target = "heading"
    let draft = "Use less space"
    const send = vi
        .fn(async (element: string, body: string) => ({ element, body }))
        .mockRejectedValueOnce(new Error("Offline"))
    const submit = () =>
        save.submit(async () => {
            await send(target, draft)
            draft = ""
        })
    const first = submit()
    save.whileIdle(() => {
        target = "link"
        draft = "Other text"
    })
    await expect(first).rejects.toThrow("Offline")
    expect(target).toBe("heading")
    expect(draft).toBe("Use less space")
    save.whileIdle(() => {
        target = "button"
        draft += " here"
    })
    await submit()
    expect(send.mock.calls).toEqual([
        ["heading", "Use less space"],
        ["button", "Use less space here"]
    ])
    expect(draft).toBe("")
})
