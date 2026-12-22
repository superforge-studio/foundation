// How much work one line, or one span, may take, whatever's in it. Anyone
// can send what's read here, on the server's one thread, so each is given
// so much when it's started and spends it on everything it reads: the
// names, the values and the message alike. Once it's gone, what's left is
// left out, and said to be (UNREAD), never written as it came. Node runs
// this file from source, for source/tracing.ts, so it imports nothing by
// `@/`.

export type Work = {
    /** The characters the patterns that find secrets still run on */
    read: number
    /** The characters still gone through once, by JSON or a single pattern */
    skimmed: number
}

// The most of a line that's read. A line is 16 KB at most, so one that
// holds an email or a webhook whole is read with room to spare
const LINE: Work = { read: 32 * 1024, skimmed: 256 * 1024 }

// A span has an address, an error and its stack, of up to 16 KB each
const SPAN: Work = { read: 64 * 1024, skimmed: 256 * 1024 }

/**
 * What one thing costs before it's read, a field, an item or an attribute,
 * in characters: so many small ones cost what a long one does.
 */
export const EACH = 16

/** What stands for something that was left out. */
export const UNREAD = "… (not read)"

export function lineWork(): Work {
    return { ...LINE }
}

export function spanWork(): Work {
    return { ...SPAN }
}

/**
 * Spends `characters` of what's left, and says whether there were as many:
 * if not, what they're for isn't read.
 */
export function spend(work: Work, kind: keyof Work, characters: number) {
    if (work[kind] < characters) {
        return false
    } else {
        work[kind] -= characters
        return true
    }
}
