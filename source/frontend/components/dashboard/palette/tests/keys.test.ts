import { describe, expect, test } from "vitest"
import { keyboardOf } from "../keyboard"
import {
    isPaletteChord,
    type KeyPress,
    paletteKeys,
    usesCommandKey
} from "../keys"

// The palette's shortcut (../keys.ts), and a phone's keyboard, which the
// palette fits above (../keyboard.ts)

function press(keys: Partial<KeyPress>): KeyPress {
    return {
        key: "k",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        ...keys
    }
}

describe("the shortcut", () => {
    test("is ⌘K on a Mac, an iPhone and an iPad, and Ctrl+K anywhere else", () => {
        expect(
            usesCommandKey(
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15"
            )
        ).toBe(true)
        expect(
            usesCommandKey(
                "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"
            )
        ).toBe(true)
        expect(
            usesCommandKey("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        ).toBe(false)
        expect(paletteKeys(true)).toEqual({ shown: ["⌘", "K"], aria: "Meta+K" })
        expect(paletteKeys(false)).toEqual({
            shown: ["Ctrl", "K"],
            aria: "Control+K"
        })
    })

    test("⌘K opens it where ⌘ is the key, and Ctrl+K doesn't, since it deletes to the end of a line there", () => {
        expect(isPaletteChord(press({ metaKey: true }), true)).toBe(true)
        expect(isPaletteChord(press({ ctrlKey: true }), true)).toBe(false)
    })

    test("Ctrl+K opens it everywhere else, and ⌘ (the Windows key) doesn't", () => {
        expect(isPaletteChord(press({ ctrlKey: true }), false)).toBe(true)
        expect(isPaletteChord(press({ metaKey: true }), false)).toBe(false)
    })

    test("with Caps Lock on, K is K", () => {
        expect(isPaletteChord(press({ key: "K", metaKey: true }), true)).toBe(
            true
        )
    })

    test("another key, another modifier with it, or the key held down never opens it", () => {
        expect(isPaletteChord(press({ key: "j", metaKey: true }), true)).toBe(
            false
        )
        expect(
            isPaletteChord(press({ metaKey: true, shiftKey: true }), true)
        ).toBe(false)
        expect(
            isPaletteChord(press({ metaKey: true, altKey: true }), true)
        ).toBe(false)
        expect(
            isPaletteChord(press({ metaKey: true, ctrlKey: true }), true)
        ).toBe(false)
        expect(
            isPaletteChord(press({ metaKey: true, repeat: true }), true)
        ).toBe(false)
        expect(isPaletteChord(press({}), true)).toBe(false)
    })
})

describe("a phone's keyboard", () => {
    test("is what the visual viewport loses, less however far the page slid up", () => {
        expect(
            keyboardOf(800, { height: 450, offsetTop: 100, scale: 1 })
        ).toEqual({ height: 350, covering: 250 })
    })

    test("is down for the browser's own bars coming and going, or zoomed in", () => {
        expect(
            keyboardOf(800, { height: 760, offsetTop: 0, scale: 1 })
        ).toEqual({ height: 0, covering: 0 })
        expect(
            keyboardOf(800, { height: 400, offsetTop: 0, scale: 2 })
        ).toEqual({ height: 0, covering: 0 })
    })
})
