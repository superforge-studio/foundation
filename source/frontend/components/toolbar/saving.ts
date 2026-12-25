// A new pick replaces the whole composer. Keep the draft and its target
// together until this save settles, even for a second keypress or a click
// that reaches the window before React has disabled the buttons.
export function commentSave(showSaving: (saving: boolean) => void) {
    let pending = false
    return {
        whileIdle(change: () => void) {
            if (!pending) {
                change()
            }
        },
        async submit(file: () => Promise<void>) {
            if (pending) {
                return
            }
            pending = true
            showSaving(true)
            try {
                await file()
            } finally {
                pending = false
                showSaving(false)
            }
        }
    }
}
