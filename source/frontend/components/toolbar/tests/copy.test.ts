import { expect, test, vi } from "vitest"
import { copyNow, copyWhenNamed, type ToolbarClipboard } from "../copy"

// Copying a note's name as it's filed, against a clipboard of the test's
// own: written in the click with the text to come, as Safari needs, else
// as text once the name is known, else not at all

// What a ClipboardItem was made with
class Item {
    constructor(readonly data: Record<string, Promise<Blob>>) {}
}
const ITEM = Item as unknown as typeof ClipboardItem

// A clipboard that takes a ClipboardItem's text as it settles, or refuses
// it, and takes text, or refuses it; `held` is what's on it
function clipboard(answers: { write?: boolean; text?: boolean } = {}) {
    const held: string[] = []
    const write = vi.fn(async (items: Item[]) => {
        const text = await items[0]?.data["text/plain"]
        if (answers.write === false || text === undefined) {
            throw new Error("NotAllowedError")
        }
        held.push(await text.text())
    })
    const writeText = vi.fn(async (text: string) => {
        if (answers.text === false) {
            throw new Error("NotAllowedError")
        }
        held.push(text)
    })
    const board = { write, writeText } as unknown as ToolbarClipboard
    return { board, held, write, writeText }
}

test("the clipboard is written in the click, and takes the name once it's known", async () => {
    const { board, held, write, writeText } = clipboard()

    const copying = copyWhenNamed(board, ITEM)
    // Before the server has answered
    expect(write).toHaveBeenCalledTimes(1)
    copying.named("Atomic Wraps #6")

    expect(await copying.copied).toBe(true)
    expect(held).toEqual(["Atomic Wraps #6"])
    expect(writeText).not.toHaveBeenCalled()
})

test("where a ClipboardItem is refused, the name is written as text", async () => {
    const { board, held } = clipboard({ write: false })

    const copying = copyWhenNamed(board, ITEM)
    copying.named("Atomic Wraps #6")

    expect(await copying.copied).toBe(true)
    expect(held).toEqual(["Atomic Wraps #6"])
})

test("a browser without ClipboardItem writes it as text", async () => {
    const { board, held, write } = clipboard()

    const copying = copyWhenNamed(board, undefined)
    copying.named("Atomic Wraps #6")

    expect(await copying.copied).toBe(true)
    expect(held).toEqual(["Atomic Wraps #6"])
    expect(write).not.toHaveBeenCalled()
})

test("a copy every way refuses says so, for the toolbar's Copy", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const { board, held } = clipboard({ write: false, text: false })

    const copying = copyWhenNamed(board, ITEM)
    copying.named("Atomic Wraps #6")

    expect(await copying.copied).toBe(false)
    expect(held).toEqual([])
})

test("nothing filed copies nothing", async () => {
    const { board, held, writeText } = clipboard()

    const copying = copyWhenNamed(board, ITEM)
    copying.named(null)

    expect(await copying.copied).toBe(false)
    expect(held).toEqual([])
    expect(writeText).not.toHaveBeenCalled()
})

test("Copy writes the name as text, and says whether it took", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const taking = clipboard()
    expect(await copyNow("Atomic Wraps #6", taking.board)).toBe(true)
    expect(taking.held).toEqual(["Atomic Wraps #6"])

    const refusing = clipboard({ text: false })
    expect(await copyNow("Atomic Wraps #6", refusing.board)).toBe(false)
    expect(await copyNow("Atomic Wraps #6", {})).toBe(false)
})
