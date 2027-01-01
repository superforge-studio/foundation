import { z } from "zod"

// A plain number, like 90, -5 or 0.5, which the setting's own schema then
// checks: a comma is refused, since it's a decimal point in some countries
const number = z
    .string()
    .trim()
    .regex(/^-?(?:\d+(?:\.\d*)?|\.\d+)$/)
    .transform(Number)
    .pipe(z.number())

/** Sends a number to Save, or leaves the editor open with a correction. */
export function saveNumber(text: string, save: (value: number) => void) {
    const checked = number.safeParse(text)
    if (!checked.success) {
        return "This wasn't saved. Enter a number in digits alone, like 90."
    }
    save(checked.data)
    return null
}
