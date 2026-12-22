import { Link, type LinkProps } from "@tanstack/react-router"
import { cn } from "cn"
import { ChevronRight } from "lucide-react"
import type { ComponentType, ReactNode } from "react"
import { type Area, allows, type Permissions } from "@/utilities/permissions"
import { card, Skeleton } from "../layout"

// What the Overview is made of (../overview.tsx): the numbers in its strip
// and the parts under it, which this app lists in ./app.ts, and the pieces
// they're drawn with: a number's tile, a part's title, which opens its
// screen, and the last row of a list cut short.

/** One of the numbers across the Overview's top. */
export type OverviewNumber = {
    /** Its own name, which keeps it apart from the others, like `unread` */
    key: string
    /**
     * The area a role reads to see it (utilities/permissions/), the one its
     * routes name. None for a number everyone on the team may see
     */
    area?: Area
    /**
     * Whether what's under it needs more room than the others', like the
     * month's money beside last month's: on a computer, it's half as wide
     * again
     */
    wide?: true
    /**
     * What it draws: a `NumberTile`, in a component of its own that asks the
     * API for the number
     */
    Tile: ComponentType
}

/** One of the parts under the numbers. */
export type OverviewPart = {
    /** Its own name, which keeps it apart from the others, like `today` */
    key: string
    /**
     * The area a role reads to see it (utilities/permissions/), the one its
     * routes name. None for a part everyone on the team may see
     */
    area?: Area
    /** What it draws: a `Section`, which asks the API for its data */
    Part: ComponentType
}

/** What the Overview shows, each list in the order it's drawn. */
export type Overview = {
    /** The strip across the top: five or so, each opening its screen */
    numbers: readonly OverviewNumber[]
    /** The parts in the wide column, and first on a phone */
    main: readonly OverviewPart[]
    /** The parts in the narrow column beside them, and after them on a phone */
    side: readonly OverviewPart[]
}

/** What of an Overview `permissions` may read, the rest left out. */
export function overviewFor(
    overview: Overview,
    permissions: Permissions
): Overview {
    const mayRead = ({ area }: { area?: Area }) =>
        area === undefined || allows(permissions, area, "read")
    return {
        numbers: overview.numbers.filter(mayRead),
        main: overview.main.filter(mayRead),
        side: overview.side.filter(mayRead)
    }
}

/** Whether an Overview lists nothing at all. */
export function isEmpty({ numbers, main, side }: Overview) {
    return numbers.length + main.length + side.length === 0
}

/**
 * The numbers, on one card: a row of them once the screen has the room, and
 * two across on a phone, where an odd one out has the last row to itself.
 */
export function NumberStrip({
    numbers
}: {
    numbers: readonly OverviewNumber[]
}) {
    return (
        <ul
            aria-label="At a glance"
            className={cn(
                card,
                "grid grid-cols-2 gap-px overflow-hidden bg-border @3xl:flex"
            )}
        >
            {numbers.map(({ key, wide, Tile }) => (
                <li
                    key={key}
                    className={cn(
                        "min-w-0 bg-card last:odd:col-span-2",
                        wide === true ? "@3xl:flex-[1.5]" : "@3xl:flex-1"
                    )}
                >
                    <Tile />
                </li>
            ))}
        </ul>
    )
}

/**
 * One of the Overview's numbers: what it counts, the number, and under it a
 * few words on it, like "2 late". The whole of it opens the screen it's
 * from, which `link` names (`linkOptions({ to, search })` checks it). On a
 * phone the number and its words share a line, so five of them leave room
 * for what's under them.
 */
export function NumberTile({
    name,
    value,
    note,
    failed = false,
    link,
    track
}: {
    name: string
    /** The number as it reads, like "6" or "$8,200", once it's known */
    value: string | undefined
    /** A few words on it, shown once the number is */
    note?: string
    /** Whether the number couldn't be loaded, and there's none to show */
    failed?: boolean
    link: LinkProps
    track: string
}) {
    return (
        <Link
            {...link}
            data-track={track}
            className="-outline-offset-2 flex h-full flex-col gap-0.5 px-4 py-2.5 transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring @3xl:gap-1 @3xl:py-4"
        >
            <span className="text-muted-foreground text-sm">{name}</span>
            <span className="flex flex-wrap items-baseline gap-x-2 @3xl:flex-col @3xl:gap-1">
                {value !== undefined ? (
                    <span className="font-heading font-semibold text-xl tabular-nums tracking-tight @3xl:text-2xl">
                        {value}
                    </span>
                ) : failed ? (
                    <span
                        aria-hidden
                        className="font-heading font-semibold text-muted-foreground text-xl @3xl:text-2xl"
                    >
                        –
                    </span>
                ) : (
                    // As tall as the number, so nothing moves as it arrives
                    <span className="flex h-7 items-center @3xl:h-8">
                        <Skeleton className="h-5 w-10 rounded-md" />
                    </span>
                )}
                <span className="min-h-4 text-muted-foreground text-xs tabular-nums">
                    {value !== undefined
                        ? note
                        : failed
                          ? "Couldn't load"
                          : null}
                </span>
            </span>
        </Link>
    )
}

/**
 * The title of one of the Overview's parts, for its `Section`: a link to
 * the screen it's a glimpse of, which `link` names
 * (`linkOptions({ to, search })` checks it).
 */
export function PartTitle({
    link,
    track,
    children
}: {
    link: LinkProps
    track: string
    children: ReactNode
}) {
    return (
        <Link
            {...link}
            data-track={track}
            className="group -mx-1 inline-flex items-center gap-1.5 rounded-md px-1 focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-10"
        >
            <span className="decoration-foreground/40 underline-offset-4 group-hover:underline">
                {children}
            </span>
            <ChevronRight
                aria-hidden
                className="size-4 text-muted-foreground"
            />
        </Link>
    )
}

/**
 * The last row of a part's list cut short, in its `li`: how many more its
 * screen has, like "3 more in Bookings", which opens it.
 */
export function MoreLink({
    link,
    track,
    children
}: {
    link: LinkProps
    track: string
    children: ReactNode
}) {
    return (
        <Link
            {...link}
            data-track={track}
            className="-outline-offset-2 flex items-center px-4 py-2.5 text-muted-foreground text-sm transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11"
        >
            {children}
        </Link>
    )
}
