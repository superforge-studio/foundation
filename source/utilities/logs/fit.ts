// What a line says, made short enough for the line (./line.ts). It works on
// what's been read already, plain JSON with no secret in it, so nothing's
// read twice. Node runs this file from source, for source/tracing.ts, so it
// imports nothing by `@/`.

// The least room a value is worth being given: a note of what's missing
const LEAST = 32

/**
 * `fields` in at most `room` characters of JSON. What's short stays whole,
 * like who sent a request and where from, and what's long shares the room
 * that leaves, so a line loses the end of an email before it loses whose it
 * was. Each part that was cut says so.
 */
export function fittedFields(fields: Record<string, unknown>, room: number) {
    return sizeOf(fields) <= room ? fields : fittedObject(fields, room)
}

function fitted(value: unknown, room: number): unknown {
    if (sizeOf(value) <= room) {
        return value
    }
    const cut = shorter(value, room)
    return sizeOf(cut) <= room ? cut : "…"
}

function shorter(value: unknown, room: number) {
    if (typeof value === "string") {
        return fittedText(value, room)
    } else if (Array.isArray(value)) {
        return fittedList(value, room)
    } else if (isObject(value)) {
        return fittedObject(value, room)
    } else {
        return "…"
    }
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null
}

// How many characters of JSON `value` takes
function sizeOf(value: unknown) {
    return JSON.stringify(value)?.length ?? 0
}

// How a text or a list says it was cut already (./errors.ts, ./plain.ts),
// which it still says once it's cut again
const CUT_TEXT = /… \((\d{1,16}) characters\)$/
const CUT_LIST = /^… \(\d{1,16} in all\)$/

function fittedText(text: string, room: number) {
    const [said = `… (${text.length} characters)`] = CUT_TEXT.exec(text) ?? []
    // Its quotes and what's said of it aside, and then by how much longer
    // JSON writes what's kept, whose line ends and quotes take two
    // characters and others six
    let kept = text.slice(0, Math.max(0, room - said.length - 2))
    while (kept !== "" && sizeOf(kept + said) > room) {
        const over = sizeOf(kept + said) / room
        kept = kept.slice(0, Math.floor(kept.length / Math.max(over, 1.05)))
    }
    return kept + said
}

function fittedList(items: unknown[], room: number) {
    const last = items.at(-1)
    const was_cut = typeof last === "string" && CUT_LIST.test(last)
    const said = was_cut ? last : `… (${items.length} in all)`
    const listed = was_cut ? items.slice(0, -1) : items
    const left = room - sizeOf(said) - 2
    const kept = listed.slice(0, Math.max(0, Math.floor(left / (LEAST + 1))))
    const values = shared(kept, left - kept.length)
    return kept.length < listed.length || was_cut ? [...values, said] : values
}

function fittedObject(value: Record<string, unknown>, room: number) {
    const { "…": was_cut, ...rest } = value
    const fields = Object.entries(rest)
    const said = was_cut ?? `${fields.length} fields in all`
    // As many of its fields as there's room to name, from the first
    let left = room - sizeOf({ "…": said }) - 1
    const kept = fields.filter(([name]) => {
        const least = sizeOf(name) + 2 + LEAST
        const fits = left >= least
        left -= fits ? least : 0
        return fits
    })
    const values = shared(
        kept.map(([, held]) => held),
        left + kept.length * LEAST
    )
    return Object.fromEntries([
        ...kept.map(([name], index) => [name, values[index]]),
        ...(kept.length < fields.length || was_cut !== undefined
            ? [["…", said]]
            : [])
    ])
}

// `values` in `room` between them: the shortest take what they need, and
// what they don't is the others' to share
function shared(values: unknown[], room: number) {
    const fits: unknown[] = [...values]
    let left = room
    values
        .map((value, index) => ({ value, index, size: sizeOf(value) }))
        .sort((one, other) => one.size - other.size)
        .forEach(({ value, index, size }, place) => {
            const share = Math.floor(left / (values.length - place))
            fits[index] = size <= share ? value : fitted(value, share)
            left -= Math.min(size, share)
        })
    return fits
}
