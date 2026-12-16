// The palette's shortcut: ⌘K on a Mac, an iPhone or an iPad, and Ctrl+K
// anywhere else, from anywhere in the admin, typing in a field included,
// since it's the way to everything. Pure, so tests/keys.test.ts runs it in
// Node.

/**
 * Whether shortcuts are written with ⌘ rather than Ctrl: on Apple's
 * devices, where Ctrl+K deletes to the end of a line in a field. An iPad
 * says it's a Mac.
 */
export function usesCommandKey(userAgent: string) {
    return /Mac|iPhone|iPad|iPod/.test(userAgent)
}

/** The keys as a shortcut's chips show them, and as `aria-keyshortcuts` says them. */
export function paletteKeys(command: boolean) {
    return {
        shown: command ? ["⌘", "K"] : ["Ctrl", "K"],
        aria: command ? "Meta+K" : "Control+K"
    }
}

/** What of a key press the palette's shortcut reads. */
export type KeyPress = {
    key: string
    metaKey: boolean
    ctrlKey: boolean
    altKey: boolean
    shiftKey: boolean
    repeat: boolean
}

/**
 * Whether a key press is the palette's shortcut: K with ⌘ alone where
 * shortcuts are written with it (`command`), or with Ctrl alone anywhere
 * else, never held down, so holding the keys doesn't flicker it open and
 * shut.
 */
export function isPaletteChord(press: KeyPress, command: boolean) {
    const chord = command
        ? press.metaKey && !press.ctrlKey
        : press.ctrlKey && !press.metaKey
    return (
        chord &&
        !press.altKey &&
        !press.shiftKey &&
        !press.repeat &&
        press.key.toLowerCase() === "k"
    )
}

/**
 * Whether a key was pressed in a dialog other than the palette's own,
 * like one that adds someone, which the palette shouldn't open over.
 */
export function insideAnotherDialog(target: EventTarget | null) {
    return (
        target instanceof Element &&
        target.closest(
            '[role="dialog"]:not([data-palette]), [role="alertdialog"]'
        ) !== null
    )
}
