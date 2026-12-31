import type { LucideIcon } from "lucide-react"
import type { ReactNode } from "react"

// What the palette lists: groups of items, each a place to go or a thing
// to do, the template's and this app's own (./app.ts), and the searches
// the server answers as typing pauses. README.md, beside the folder, has
// how an app adds its own.

/** Something the palette lists, to go to or to do. */
export type PaletteItem = {
    // Unique in its group
    id: string
    // What it's called, which typing finds it by first
    title: string
    // Other words it's found by, which aren't shown, like "Sign out" for
    // Log out
    keywords?: readonly string[]
    // A line under the title, like the words around a result's match
    detail?: ReactNode
    // At the end of its row, like when it happened
    meta?: ReactNode
    // Its icon, or a picture of its own in its place, like someone's
    // initials
    icon?: LucideIcon
    picture?: ReactNode
    // The name a click on it is counted by (`data-track`), what it is and
    // never who or what it's about: `palette-screen`, not a contact's name
    track: string
    // Where you are now, which its row marks
    current?: boolean
    // What it asks before it's done, for what can't be taken back with
    // Back, like logging out: a second Enter or tap does it
    confirm?: string
} & PaletteAction

/**
 * What choosing an item does: opens an address in the app, or does it.
 * An async `run` keeps the palette open until it finishes, and shows a
 * failure with Retry if it rejects.
 */
export type PaletteAction = { href: string } | { run: () => unknown }

/** A heading over the items under it. */
export type PaletteGroup = {
    key: string
    heading: string
    items: readonly PaletteItem[]
    // Where it's listed: before what the searches find (the default), or
    // after it, once they've answered for what's typed, so it never moves
    // down under results that arrive late, and what it does is never what
    // Enter picks while they're on their way. What changes something,
    // like logging out, goes after
    place?: "before" | "after"
    // Listed only while nothing is typed, like what was opened lately,
    // which the searches find themselves once something is
    untilTyped?: boolean
    // Listed only once something is, like the parts of Settings, which
    // would be a long way to scroll past while nothing is
    onceTyped?: boolean
}

/** A search the server answers, asked once typing pauses. */
export type PaletteSearch = {
    key: string
    // Over what it finds: "Results"
    heading: string
    // What it finds for what's typed, in the order the server ranks it,
    // each item listed whatever the words, since the server matched it.
    // It's asked what's typed from its first word, with a space after
    // its last kept, which says that word is finished: trim it for a
    // search that doesn't read it
    find: (
        query: string,
        signal: AbortSignal
    ) => Promise<readonly PaletteItem[]>
    // The fewest characters it's asked with: 1 unless it says
    shortest?: number
    // Under the list while nothing matches, what it searches: "Contacts
    // are found by name, email or phone."
    about?: string
}

/**
 * What an app adds to the palette (./app.ts): its groups, matched in the
 * browser as each key is typed, and its searches, which the server
 * answers.
 */
export type AppPalette = {
    groups: readonly PaletteGroup[]
    searches: readonly PaletteSearch[]
}
