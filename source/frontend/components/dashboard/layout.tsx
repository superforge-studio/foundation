import { cn } from "cn"
import { type ReactNode, useId } from "react"
import { PaletteButton } from "./palette/palette"

// How a screen of the admin is laid out: the pieces every screen is drawn
// with, so each has the same width, padding, spacing, headings and
// surfaces, and none writes its own. A screen is a `Screen`, its title a
// `ScreenHeader`, each part of it a `Section`, and what a part shows sits
// on a `Card`. README.md, beside this file, has the rules, and
// tests/layout.test.ts fails a screen drawn on these pieces that writes
// its own frame, card or heading.

/** The gap between a screen's parts: its header, then each section. */
const PARTS_GAP = "gap-10"

// The way back to a list, a link first in the column (`BackToList`,
// shell.tsx), goes with the title under it: half the parts' gap from it
const BACK_GAP = "[&>a:first-child]:-mb-5"

// A screen's widths: `page` for one column of reading, a form or settings,
// and `wide` for a report, whose tiles, tables and charts want the room
const WIDTHS = {
    page: "max-w-3xl",
    wide: "max-w-6xl"
} as const

/** How wide a screen's column runs, at most. */
export type ScreenWidth = keyof typeof WIDTHS

/**
 * A screen of the admin, alone in the frame: it scrolls (the frame never
 * does), centers its column at `width`, pads it, and spaces its children,
 * the header and each section, one gap apart.
 */
export function Screen({
    width = "page",
    children
}: {
    width?: ScreenWidth
    children: ReactNode
}) {
    return (
        <div className="relative min-h-0 flex-1 overflow-y-auto">
            <ScreenColumn width={width}>{children}</ScreenColumn>
        </div>
    )
}

/**
 * A screen's column without the scroll, for what scrolls already: the
 * detail beside a list (`Panes`, in shell.tsx, scrolls each half). It's a
 * container, so what's in it lays itself out by the column's width with
 * `@md:` and the like, never by the window's: beside a list, a detail is
 * far narrower than the window.
 */
export function ScreenColumn({
    width = "page",
    children
}: {
    width?: ScreenWidth
    children: ReactNode
}) {
    return (
        <div
            className={cn(
                "@container mx-auto flex w-full min-w-0 flex-col px-4 py-6 sm:px-8 sm:py-8",
                PARTS_GAP,
                BACK_GAP,
                WIDTHS[width]
            )}
        >
            {children}
        </div>
    )
}

/**
 * A screen's title, the one `h1` it has, with a line on what it is and,
 * at its right, level with the title however long that line runs, what
 * acts on the whole screen or says how it stands, like a range, a button
 * or a status. Where there's no room beside the title, they go under it.
 * Under them, `children`: what moves between views of it, like tabs. On a
 * phone, Search beside the title opens the palette (./palette/). The
 * detail beside a list passes `level={2}`: the list's `ListHeader` has the
 * screen's `h1`, and the detail's title, as large, is the `h2` under it.
 */
export function ScreenHeader({
    title,
    description,
    actions,
    level = 1,
    children
}: {
    title: ReactNode
    description?: ReactNode
    actions?: ReactNode
    level?: 1 | 2
    children?: ReactNode
}) {
    const Title = level === 1 ? "h1" : "h2"
    return (
        <header className="flex min-w-0 flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
                <div className="flex min-w-0 flex-1 basis-80 items-start gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <Title className="text-balance font-heading font-semibold text-2xl tracking-tight">
                            {title}
                        </Title>
                        {description !== undefined && (
                            <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                                {description}
                            </p>
                        )}
                    </div>
                    {/* A phone's way to the palette, which has no sidebar
                        to put its box in: beside the screen's title */}
                    {level === 1 && (
                        <PaletteButton className="-mr-2 pointer-coarse:-my-1" />
                    )}
                </div>
                {/* Beside the title, 40 pixels tall, as its tallest is,
                    over the title's own 32, so they share a center line
                    whatever it holds. On a phone they're under it */}
                {Boolean(actions) && (
                    <div className="flex flex-wrap items-center gap-2 sm:-my-1 sm:min-h-10">
                        {actions}
                    </div>
                )}
            </div>
            {children}
        </header>
    )
}

/**
 * The head of the list in `Panes` (shell.tsx), above its rows: the screen's
 * `h1`, a line on what's in it, what acts on it beside them, like Add, and
 * under them `children`, like a search box. It doesn't scroll with the rows.
 * Beside the detail (`split:`), the title is a part's size, since the list
 * is narrow and its rows are what it shows, and it's level with the
 * business's mark at the sidebar's head (`h-14`, shell.tsx), on every
 * list: with nothing under the title, the two heads are as tall, so the
 * line under them is one line. Alone, as on a phone, the list
 * is the screen, so its title is every screen's (`ScreenHeader`), as large
 * and as far from the top. The title gives way to what's beside it, so on
 * a narrow phone Search stays at the right.
 */
export function ListHeader({
    title,
    description,
    actions,
    children
}: {
    title: ReactNode
    description?: ReactNode
    actions?: ReactNode
    children?: ReactNode
}) {
    return (
        // Beside the detail, the title's row (2rem) between two paddings and
        // the line under it come to the sidebar's 3.5rem
        <header className="flex shrink-0 flex-col gap-3 border-b px-4 pt-6 pb-3 sm:pt-8 split:py-[calc((1.5rem-1px)/2)]">
            <div className="flex flex-col">
                <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1">
                    <h1 className="min-w-0 flex-1 basis-24 text-balance font-heading font-semibold text-2xl tracking-tight split:text-base">
                        {title}
                    </h1>
                    {/* As tall as a finger needs over the title's own
                        height, as Search is, so the title stays where it
                        is on every list */}
                    {Boolean(actions) && (
                        <div className="flex shrink-0 items-center gap-2 pointer-coarse:-my-1">
                            {actions}
                        </div>
                    )}
                    {/* A phone's way to the palette, as beside a screen's
                        title */}
                    <PaletteButton className="-mr-2 ml-auto pointer-coarse:-my-1" />
                </div>
                {description !== undefined && (
                    <p className="mt-0.5 text-pretty text-muted-foreground text-sm split:-mt-0.5 split:text-xs">
                        {description}
                    </p>
                )}
            </div>
            {children}
        </header>
    )
}

/** The classes of a part's heading, an `h2`, as `Section` draws it. */
export const sectionHeading =
    "font-heading font-semibold text-base tracking-tight"

/**
 * A part of a screen: its heading, a line on what it shows or how it's
 * counted, what acts on it beside them, and it.
 */
export function Section({
    title,
    note,
    actions,
    className,
    children
}: {
    title: ReactNode
    note?: ReactNode
    actions?: ReactNode
    className?: string
    children: ReactNode
}) {
    const heading = useId()
    return (
        <section
            aria-labelledby={heading}
            className={cn("flex min-w-0 flex-col gap-4", className)}
        >
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
                {/* A line under the heading wants the width, so what acts on
                    the part goes under both where there's no room; beside
                    a heading alone it stays for as long as it fits */}
                <div
                    className={cn(
                        "flex min-w-0 flex-1 flex-col gap-1",
                        note === undefined ? "basis-auto" : "basis-80"
                    )}
                >
                    <h2 id={heading} className={sectionHeading}>
                        {title}
                    </h2>
                    {note !== undefined && (
                        <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                            {note}
                        </p>
                    )}
                </div>
                {/* A row sits on its first item's line of text. That's a
                    button's icon where it has one, which would leave its
                    words above the heading's, so an empty word goes first */}
                {Boolean(actions) && (
                    <div className="flex min-w-0 items-center before:w-0 before:text-sm before:content-['\200b']">
                        {actions}
                    </div>
                )}
            </div>
            {children}
        </section>
    )
}

/**
 * Several of a screen's parts that go together, kept the screen's gap
 * apart, as they would be without it: a wrapper round parts that isn't
 * one of these stops the screen's gap at it, and they touch. `busy` dims
 * them, and marks them so, while what replaces them loads: a new range
 * redraws only the numbers, and nothing on the screen moves.
 */
export function Parts({
    busy = false,
    children
}: {
    busy?: boolean
    children: ReactNode
}) {
    return (
        <div
            aria-busy={busy || undefined}
            className={cn(
                "flex min-w-0 flex-col transition-opacity duration-150 motion-reduce:transition-none",
                PARTS_GAP,
                busy && "opacity-60"
            )}
        >
            {children}
        </div>
    )
}

/**
 * The classes of the screen's one surface, for an element that isn't a
 * `div`, like a list (`cn(card, "divide-y")` on a `ul`): every box a part
 * draws is on it, with the same corner and the card's background, never
 * the page's showing through.
 */
export const card = "min-w-0 rounded-xl border bg-card text-card-foreground"

/**
 * What a part shows, on the screen's one surface: rows go straight in, and
 * anything else asks for `padded`.
 */
export function Card({
    padded = false,
    className,
    children
}: {
    padded?: boolean
    className?: string
    children: ReactNode
}) {
    return (
        <div className={cn(card, padded && "p-4 sm:p-5", className)}>
            {children}
        </div>
    )
}

/**
 * A list on a card with nothing in it yet: the card it would be on, and a
 * line that says what would fill it.
 */
export function EmptyCard({ children }: { children: ReactNode }) {
    return (
        <p
            className={cn(
                card,
                "px-4 py-3 text-pretty text-muted-foreground text-sm"
            )}
        >
            {children}
        </p>
    )
}

/**
 * Where something will be once it loads, in its shape and size: a card's
 * by default, a line of text's with `rounded-md` and a height. Never a
 * spinner, and still under `prefers-reduced-motion`.
 */
export function Skeleton({ className }: { className?: string }) {
    return (
        <div
            aria-hidden
            className={cn(
                "animate-pulse rounded-xl bg-muted motion-reduce:animate-none",
                className
            )}
        />
    )
}
