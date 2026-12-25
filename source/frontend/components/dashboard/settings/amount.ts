import { z } from "zod"

// Allow a dollar sign and US thousands separators. Check the grouping
// before removing commas so a decimal comma can't raise an approval limit.
const amount = z
    .string()
    .trim()
    .regex(/^\$?\s*(?:(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/)
    .transform((text) => Number(text.replace(/[$,]/g, "")))
    .pipe(z.number().nonnegative())

/** Sends a valid amount to Save, or leaves the editor open with a correction. */
export function saveAmount(text: string, save: (value: number) => void) {
    const checked = amount.safeParse(text)
    if (!checked.success) {
        return "This amount wasn't saved. For five dollars, enter 5.00 with a period."
    }
    save(checked.data)
    return null
}
