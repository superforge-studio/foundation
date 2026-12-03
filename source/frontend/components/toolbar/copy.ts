// Copying a note's name as it's filed, like "Atomic Wraps #6", the app's
// project on Infra and the note's number on its board, so whoever filed it
// can paste it into Claude Code ("Take Atomic Wraps #6"). The name is only
// known once the server answers, after the click that saved it, and Safari
// lets a page write the clipboard only inside a click: so the copy starts
// in the click, with the text to come (`copyWhenNamed`), and where that
// doesn't work, the name is copied as it's known, and failing that, the
// toolbar shows it with a Copy button, a click of its own (`copyNow`).

/** The clipboard's calls the toolbar makes, which a test stands in for */
export type ToolbarClipboard = Partial<Pick<Clipboard, "write" | "writeText">>

/** `ClipboardItem`, where the browser has it */
type ItemMaker = typeof ClipboardItem | undefined

/** A copy started before the name it copies is known. */
export type PendingCopy = {
    /** The note's name once it's filed, or null when it wasn't */
    named: (name: string | null) => void
    /** Whether the name reached the clipboard; never rejects */
    copied: Promise<boolean>
}

/**
 * Starts copying a name that isn't known yet: called inside the click (or
 * the keypress) that files the note, before anything is awaited, and given
 * the name once the server answers, or null if nothing was filed. Writes
 * the clipboard straight away with a `ClipboardItem` whose text is a
 * promise that settles with the name, as Safari needs, and where that
 * fails, writes the name as text once it's known, as Chrome and Firefox
 * allow after the click.
 */
export function copyWhenNamed(
    clipboard: ToolbarClipboard | undefined = navigator.clipboard,
    Item: ItemMaker = globalThis.ClipboardItem
): PendingCopy {
    let named: (name: string | null) => void = () => {}
    const name = new Promise<string | null>((resolve) => {
        named = resolve
    })
    const copied = writeWhenNamed(name, clipboard, Item).then(
        async (written) => {
            if (written) {
                return true
            }
            const known = await name
            return known !== null && (await writeText(known, clipboard))
        }
    )
    return { named, copied }
}

/** Copies `name` now: Copy's click, where copying as it was filed failed. */
export function copyNow(
    name: string,
    clipboard: ToolbarClipboard | undefined = navigator.clipboard
): Promise<boolean> {
    return writeText(name, clipboard)
}

// The clipboard written now, with a text that's a promise of the name,
// which rejects when nothing was filed; false wherever that can't be done
function writeWhenNamed(
    name: Promise<string | null>,
    clipboard: ToolbarClipboard | undefined,
    Item: ItemMaker
): Promise<boolean> {
    const write = clipboard?.write
    if (Item === undefined || write === undefined) {
        return Promise.resolve(false)
    }
    try {
        const text = name.then((known) => {
            if (known === null) {
                throw new Error("Nothing was filed, so there's nothing to copy")
            }
            return new Blob([known], { type: "text/plain" })
        })
        // The write settles it, or nothing does: a save that failed isn't
        // an error of the page's
        text.catch(() => {})
        return write.call(clipboard, [new Item({ "text/plain": text })]).then(
            () => true,
            () => false
        )
    } catch (error) {
        console.debug("Toolbar: the clipboard couldn't take the name", {
            error
        })
        return Promise.resolve(false)
    }
}

// The name written as text, false where the browser refuses
async function writeText(
    name: string,
    clipboard: ToolbarClipboard | undefined
): Promise<boolean> {
    try {
        if (clipboard?.writeText === undefined) {
            return false
        }
        await clipboard.writeText(name)
        return true
    } catch (error) {
        console.debug("Toolbar: the name couldn't be copied", { error })
        return false
    }
}

// Whether this browser copies a filed note's name, in localStorage: on
// unless someone unchecked it, and on again in a browser that won't keep it
const STORED_COPY = "superforge-toolbar-copy-name"

/** Whether the comment box's Copy name starts checked in this browser. */
export function readCopyName(): boolean {
    try {
        return localStorage.getItem(STORED_COPY) !== "off"
    } catch (error) {
        console.debug("Toolbar: Copy name couldn't be read", { error })
        return true
    }
}

/** Keeps Copy name checked or not, for the next comment in this browser. */
export function keepCopyName(copy: boolean) {
    try {
        if (copy) {
            localStorage.removeItem(STORED_COPY)
        } else {
            localStorage.setItem(STORED_COPY, "off")
        }
    } catch (error) {
        console.debug("Toolbar: Copy name couldn't be kept", { error })
    }
}
