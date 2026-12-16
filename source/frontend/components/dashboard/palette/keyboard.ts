import { useEffect, useState } from "react"

// A phone's on-screen keyboard, for the palette, which fills a phone's
// screen. iOS doesn't shrink the page for its keyboard: it slides the page
// up under it until the field shows, so the end of the palette's list
// would sit behind the keyboard. The visual viewport says how much of the
// window the keyboard takes, and the palette fits itself above it. And iOS
// only brings the keyboard up for a field focused in the tap itself, which
// the palette's field, a render away, isn't (`holdKeyboard`).

/** How much of the window a phone's on-screen keyboard takes. */
export type OnScreenKeyboard = {
    // How tall it is, or 0 while it's down
    height: number
    // How much of the page's bottom edge it hides: its height, less
    // however far the phone has slid the page up to show the field
    covering: number
}

/** No keyboard. */
export const KEYBOARD_DOWN: OnScreenKeyboard = { height: 0, covering: 0 }

// A difference smaller than this is the browser's own bars coming and going
const KEYBOARD_THRESHOLD = 60

/**
 * The keyboard from the window's height and the visual viewport's. Zoomed
 * in, the visual viewport is smaller for that, not for a keyboard.
 */
export function keyboardOf(
    window_height: number,
    view: { height: number; offsetTop: number; scale: number }
): OnScreenKeyboard {
    const height = window_height - view.height
    if (view.scale !== 1 || height <= KEYBOARD_THRESHOLD) {
        return KEYBOARD_DOWN
    } else {
        return {
            height: Math.round(height),
            covering: Math.max(0, Math.round(height - view.offsetTop))
        }
    }
}

function measure(): OnScreenKeyboard {
    const view = window.visualViewport
    if (view === null) {
        return KEYBOARD_DOWN
    }
    return keyboardOf(window.innerHeight, view)
}

/** The on-screen keyboard, as it comes up, goes down and resizes. */
export function useOnScreenKeyboard() {
    const [keyboard, setKeyboard] = useState(measure)
    useEffect(() => {
        const view = window.visualViewport
        if (view === null) {
            return
        }
        const update = () => {
            const next = measure()
            setKeyboard((was) =>
                was.height === next.height && was.covering === next.covering
                    ? was
                    : next
            )
        }
        view.addEventListener("resize", update)
        view.addEventListener("scroll", update)
        update()
        return () => {
            view.removeEventListener("resize", update)
            view.removeEventListener("scroll", update)
        }
    }, [])
    return keyboard
}

// How long the keyboard is held for a field on its way before it's let go
const HELD_FOR = 2000

// The field that holds it, made the first time it's needed
let holder: HTMLInputElement | null = null

/**
 * Brings a phone's keyboard up now, in a tap, for the palette's field,
 * which takes the cursor from a hidden field of this one's own as it
 * opens. If nothing has in a couple of seconds, the keyboard goes again.
 */
export function holdKeyboard() {
    if (holder === null) {
        holder = document.createElement("input")
        holder.setAttribute("aria-hidden", "true")
        holder.tabIndex = -1
        // 16px, so iOS doesn't zoom in on it
        holder.className =
            "pointer-events-none fixed top-0 left-0 size-px text-base opacity-0"
        document.body.append(holder)
    }
    const field = holder
    field.focus({ preventScroll: true })
    setTimeout(() => {
        if (document.activeElement === field) {
            field.blur()
        }
    }, HELD_FOR)
}
