import { cn } from "cn"
import { type ReactNode, useLayoutEffect, useRef } from "react"

// The box a dashboard's sections scroll in: the sidebar's, and a phone's
// under More (./shell.tsx, ./phone.tsx). An app with many sections has
// more than fit a laptop's screen, so the box keeps the one that's open in
// view, and its bottom edge fades while there's more below.

/** Clear space, in pixels, kept between what's shown and the box's edges. */
const CLEAR = 48

/**
 * How far down a box scrolls to show what runs from `top` to `bottom` in
 * it, `clear` pixels from its edges: no further than it must, and not at
 * all for what's already in view. What's too tall to fit shows its top.
 */
export function scrolledToShow({
    top,
    bottom,
    scrolled,
    height,
    clear
}: {
    top: number
    bottom: number
    scrolled: number
    height: number
    clear: number
}) {
    const furthest = Math.max(0, top - clear)
    if (furthest < scrolled) {
        return furthest
    } else {
        return Math.min(furthest, Math.max(scrolled, bottom + clear - height))
    }
}

// Scrolls the box, and nothing it's in, to show something in it.
// `scrollIntoView` would scroll the page too, on a phone held sideways,
// whose window is shorter than the frame, so there it's the part of the
// box above the window's edge that counts
function show(box: HTMLElement, shown: Element) {
    const { top: edge } = box.getBoundingClientRect()
    const { top, bottom } = shown.getBoundingClientRect()
    const start = edge - box.scrollTop
    box.scrollTop = scrolledToShow({
        top: top - start,
        bottom: bottom - start,
        scrolled: box.scrollTop,
        height: Math.min(box.clientHeight, window.innerHeight - edge),
        clear: CLEAR
    })
}

// The link to the section that's open, in the box or in one of its groups
function openLink(within: Element) {
    return within.querySelector("[aria-current=page]")
}

/**
 * The box itself. `current` is the address of the section that's open, or
 * undefined for none: as it changes, or the box first shows, as when a
 * phone is turned sideways, the box scrolls to it, and moving about inside
 * one section leaves the box where it was scrolled. A closed group that's
 * opened by hand is brought into view too, so opening the last one shows
 * what's in it.
 */
export function SectionsBox({
    current,
    className,
    children
}: {
    current: string | undefined
    className?: string
    children: ReactNode
}) {
    const box = useRef<HTMLDivElement>(null)
    const content = useRef<HTMLDivElement>(null)

    useLayoutEffect(() => {
        if (current !== undefined && box.current !== null) {
            const link = openLink(box.current)
            if (link !== null) {
                show(box.current, link)
            }
        }
    }, [current])

    // `data-more` is set here, not drawn by React, so the fade follows the
    // scroll without drawing the sections again
    useLayoutEffect(() => {
        const element = box.current
        const inside = content.current
        if (element === null || inside === null) {
            return
        }
        // Not drawn at all where a phone has its tabs instead (`md:flex`)
        let drawn = element.clientHeight > 0
        const resized = () => {
            const link = openLink(element)
            if (!drawn && element.clientHeight > 0 && link !== null) {
                show(element, link)
            }
            drawn = element.clientHeight > 0
            measure()
        }
        const measure = () => {
            const below =
                element.scrollHeight - element.clientHeight - element.scrollTop
            element.toggleAttribute("data-more", below > 1)
        }
        // A `details` says it's toggled without bubbling, so on the way down
        const opened = (event: Event) => {
            const group = event.target
            if (group instanceof HTMLDetailsElement && group.open) {
                show(element, openLink(group) ?? group)
            }
        }
        measure()
        const observer = new ResizeObserver(resized)
        observer.observe(element)
        observer.observe(inside)
        element.addEventListener("scroll", measure, { passive: true })
        element.addEventListener("toggle", opened, true)
        return () => {
            observer.disconnect()
            element.removeEventListener("scroll", measure)
            element.removeEventListener("toggle", opened, true)
        }
    }, [])

    return (
        <div
            ref={box}
            className={cn(
                // `scroll-pb-12` keeps a link the keyboard moves to out of
                // the fade
                "relative min-h-0 flex-1 scroll-pb-12 overflow-y-auto data-more:mask-b-from-[calc(100%-3rem)]",
                className
            )}
        >
            <div ref={content}>{children}</div>
        </div>
    )
}
