import { Autocomplete } from "@base-ui/react/autocomplete"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import { Check, CircleAlert, LoaderCircle, Search } from "lucide-react"
import {
    type RefObject,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore
} from "react"
import { Button } from "@/frontend/components/primitives/button"
import {
    DialogClose,
    DialogOverlay,
    DialogPortal,
    DialogTitle
} from "@/frontend/components/primitives/dialog"
import { Keys } from "@/frontend/components/primitives/kbd"
import { track } from "@/frontend/visitors"
import { usePaletteAction } from "./action"
import { useAppPalette } from "./app"
import type { PaletteItem } from "./items"
import { useOnScreenKeyboard } from "./keyboard"
import { type ListedGroup, type ListedItem, listFor } from "./match"
import { RESULTS_SEARCH } from "./results"
import { usePaletteSearches } from "./searches"
import { type PaletteFrame, useTemplatePalette } from "./template"

// The palette itself: a field over a list, which narrows as each key is
// typed, then fills in what the server finds as typing pauses
// (./searches.ts). Arrows move through the list, Enter opens what's picked
// and Escape closes it. It drops a little from near the top of the
// screen, so the field stays put while the list under it narrows. On a
// phone it fills the screen, above the keyboard, with Cancel beside the
// field.

// Tailwind's `md`, under which the palette fills the screen
const PHONE = "(width < 48rem)"

export function PaletteDialog({
    open,
    onOpenChange,
    frame
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    frame: PaletteFrame
}) {
    const input = useRef<HTMLInputElement>(null)
    // On a phone it's as tall as what the keyboard leaves showing: iOS
    // slides the page up under its keyboard rather than shrinking it,
    // which would hide the end of the list behind it
    const phone = useMatches(PHONE)
    const keyboard = useOnScreenKeyboard()
    const fitted =
        phone && keyboard.height > 0
            ? {
                  top: keyboard.height - keyboard.covering,
                  bottom: keyboard.covering
              }
            : undefined

    return (
        <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
            <DialogPortal>
                <DialogOverlay />
                {/* `data-private`: it's drawn outside the admin, which is,
                    and it lists people's names and the business's own
                    data, so a click in it never sends the text it showed */}
                <DialogPrimitive.Popup
                    data-palette=""
                    data-private=""
                    initialFocus={input}
                    style={fitted}
                    className={cn(
                        "fixed top-[12vh] left-1/2 z-50 flex max-h-[76vh] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-xl bg-popover text-popover-foreground text-sm shadow-lg outline-none ring-1 ring-foreground/10 sm:max-w-xl",
                        // Down from a little above, and back up as it goes
                        "transition-[opacity,translate] duration-150 ease-out data-ending-style:-translate-y-1 data-starting-style:-translate-y-1 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none",
                        // The whole screen on a phone
                        "max-md:inset-0 max-md:max-h-none max-md:max-w-none max-md:translate-x-0 max-md:rounded-none max-md:pt-[env(safe-area-inset-top)] max-md:shadow-none max-md:ring-0",
                        // Clear of the home indicator, unless the keyboard
                        // is over it
                        fitted === undefined &&
                            "max-md:pb-[env(safe-area-inset-bottom)]"
                    )}
                >
                    <DialogTitle className="sr-only">Search</DialogTitle>
                    <PaletteBody
                        input={input}
                        frame={frame}
                        phone={phone}
                        close={() => onOpenChange(false)}
                    />
                </DialogPrimitive.Popup>
            </DialogPortal>
        </DialogPrimitive.Root>
    )
}

// The field, the list and the keys under them: drawn as the palette
// opens, so each opening starts empty
function PaletteBody({
    input,
    frame,
    phone,
    close
}: {
    input: RefObject<HTMLInputElement | null>
    frame: PaletteFrame
    phone: boolean
    close: () => void
}) {
    const navigate = useNavigate()
    const app = useAppPalette()
    const template = useTemplatePalette(frame)
    const [typed, setTyped] = useState("")
    // The template's Results first, then the app's own searches
    const asked = useMemo(
        () => [RESULTS_SEARCH, ...app.searches],
        [app.searches]
    )
    const searches = usePaletteSearches(asked, typed)
    const searching = searches.some((search) => search.searching)
    const failed = searches.some((search) => search.failed)
    const list = listFor({
        typed,
        groups: [...app.groups, ...template],
        found: searches.map((search) => search.found),
        searching
    })

    // The row that's asked before it acts, until the highlight moves off
    // it or something's typed, and what a screen reader is told of it
    const [asking, setAsking] = useState<string | null>(null)
    const [said, setSaid] = useState("")
    const { action, run } = usePaletteAction(close)
    const running = action?.status === "running"
    const failure =
        action?.status === "failed"
            ? { item: action.item, message: action.message, retrying: false }
            : action?.status === "running" && action.failed !== null
              ? { item: action.item, message: action.failed, retrying: true }
              : null

    function choose(item: ListedItem) {
        if (running) {
            return
        }
        const retrying =
            action?.status === "failed" && action.item.key === item.key
        if (item.confirm !== undefined && asking !== item.key && !retrying) {
            setAsking(item.key)
            setSaid(`${item.confirm} Press Enter again to do it.`)
            return
        }
        setAsking(null)
        track("palette-chose", { item: item.track, typed: typed !== "" })
        if ("href" in item) {
            close()
            void navigate({ href: item.href })
        } else {
            run(item)
        }
    }

    return (
        <Autocomplete.Root
            inline
            open
            items={list}
            // Matched and ranked by ./match.ts, not by Base UI
            filter={null}
            value={typed}
            onValueChange={(value, details) => {
                // Picking a row never writes its title into the field
                if (details.reason === "item-press") {
                    return
                }
                setTyped(value)
                setAsking(null)
            }}
            itemToStringValue={(item: ListedItem) => item.title}
            autoHighlight="always"
            keepHighlight
            onItemHighlighted={(item: ListedItem | undefined) => {
                if (item?.key !== asking) {
                    setAsking(null)
                }
            }}
        >
            <div className="flex shrink-0 items-center gap-2 border-b px-3">
                {searching ? (
                    <LoaderCircle
                        aria-hidden
                        className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
                    />
                ) : (
                    <Search
                        aria-hidden
                        className="size-4 shrink-0 text-muted-foreground"
                    />
                )}
                <Autocomplete.Input
                    ref={input}
                    aria-label="Search"
                    placeholder="Search…"
                    className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground pointer-coarse:text-base"
                />
                {phone && (
                    <DialogClose
                        data-track="palette-cancel"
                        render={<Button variant="ghost" className="-mr-1" />}
                    >
                        Cancel
                    </DialogClose>
                )}
            </div>

            {/* The rest of the screen on a phone, scrolling on its own */}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
                <Autocomplete.Empty>
                    <Nothing
                        typed={typed}
                        searching={searching}
                        failed={failed}
                        about={asked.flatMap((search) =>
                            search.about === undefined ? [] : [search.about]
                        )}
                    />
                </Autocomplete.Empty>
                <Autocomplete.List aria-busy={searching}>
                    {(group: ListedGroup) => (
                        <Autocomplete.Group
                            key={group.key}
                            items={[...group.items]}
                            className="flex flex-col not-first:mt-2"
                        >
                            <Autocomplete.GroupLabel className="px-2.5 pt-1.5 pb-1 font-medium text-muted-foreground text-xs">
                                {group.heading}
                            </Autocomplete.GroupLabel>
                            <Autocomplete.Collection>
                                {(item: ListedItem) => (
                                    <Row
                                        key={item.key}
                                        item={item}
                                        asking={asking === item.key}
                                        running={
                                            running &&
                                            action.item.key === item.key
                                        }
                                        onChoose={() => choose(item)}
                                    />
                                )}
                            </Autocomplete.Collection>
                        </Autocomplete.Group>
                    )}
                </Autocomplete.List>
            </div>

            {failure !== null && (
                <div
                    role="alert"
                    className="flex shrink-0 items-center justify-between gap-3 border-t px-3 py-2.5 text-sm"
                >
                    <span className="flex min-w-0 items-start gap-2 text-pretty text-destructive">
                        <CircleAlert
                            aria-hidden
                            className="mt-0.5 size-4 shrink-0"
                        />
                        <span>
                            {failure.item.title} didn't work: {failure.message}.
                        </span>
                    </span>
                    <Button
                        data-track="palette-retry"
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={failure.retrying}
                        onClick={() => run(failure.item)}
                        className="shrink-0"
                    >
                        {failure.retrying ? "Retrying…" : "Retry"}
                    </Button>
                </div>
            )}

            <p aria-live="polite" className="sr-only">
                {said}
            </p>

            {/* No keyboard to press them on, on a touch screen */}
            <div
                aria-hidden
                className="flex shrink-0 items-center gap-4 border-t px-3 py-2 text-muted-foreground text-xs pointer-coarse:hidden"
            >
                <span className="flex items-center gap-1.5">
                    <Keys keys={["↑", "↓"]} />
                    Move
                </span>
                <span className="flex items-center gap-1.5">
                    <Keys keys={["Enter"]} />
                    Open
                </span>
                <span className="flex items-center gap-1.5">
                    <Keys keys={["Esc"]} />
                    Close
                </span>
            </div>
        </Autocomplete.Root>
    )
}

// A row: its icon or picture, its title with a line under it if it has
// one, and at its end when it happened, or that you're there. One that
// asks first says its question in its title's place until it's chosen
// again
function Row({
    item,
    asking,
    running,
    onChoose
}: {
    item: ListedItem
    asking: boolean
    running: boolean
    onChoose: () => void
}) {
    const Icon = item.icon
    return (
        <Autocomplete.Item
            data-track={item.track}
            value={item}
            onClick={onChoose}
            aria-busy={running || undefined}
            aria-current={item.current === true ? "page" : undefined}
            className="group/row flex min-h-9 cursor-default scroll-my-1.5 items-center gap-3 rounded-lg px-2.5 py-1.5 outline-none select-none data-highlighted:bg-muted pointer-coarse:min-h-11"
        >
            <span
                aria-hidden
                className="flex size-5 shrink-0 items-center justify-center text-muted-foreground group-data-highlighted/row:text-foreground"
            >
                {item.picture ??
                    (Icon === undefined ? null : <Icon className="size-4" />)}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">
                    {asking ? item.confirm : item.title}
                </span>
                {item.detail !== undefined && !asking && (
                    <span className="truncate text-muted-foreground text-xs">
                        {item.detail}
                    </span>
                )}
            </span>
            <RowEnd item={item} asking={asking} running={running} />
        </Autocomplete.Item>
    )
}

// The end of a row: a spinner while an async action runs, Enter again while
// it asks, when it happened, or a check where you are
function RowEnd({
    item,
    asking,
    running
}: {
    item: PaletteItem
    asking: boolean
    running: boolean
}) {
    if (running) {
        return (
            <LoaderCircle
                aria-hidden
                className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
            />
        )
    } else if (asking) {
        return (
            <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
                <span className="flex items-center gap-1.5 pointer-coarse:hidden">
                    <Keys keys={["Enter"]} />
                    again
                </span>
                <span className="hidden pointer-coarse:inline">Tap again</span>
            </span>
        )
    } else if (item.meta !== undefined) {
        return (
            <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                {item.meta}
            </span>
        )
    } else if (item.current === true) {
        return <Check aria-hidden className="size-4 shrink-0 text-foreground" />
    } else {
        return null
    }
}

// What the list says with nothing in it: that it's still searching, that
// a search failed, or that nothing matches, with what the searches look
// through. One size whatever it says, so results arriving take its place
// rather than moving it
function Nothing({
    typed,
    searching,
    failed,
    about
}: {
    typed: string
    searching: boolean
    failed: boolean
    about: readonly string[]
}) {
    if (typed.trim() === "") {
        return null
    }
    return (
        <div className="flex min-h-24 flex-col justify-center gap-1 px-3 py-4">
            {searching ? (
                <span key="searching" className="text-muted-foreground">
                    Searching…
                </span>
            ) : failed ? (
                <span key="failed">
                    The search didn't answer. The server may be restarting: type
                    again in a moment.
                </span>
            ) : (
                <span key="nothing" className="text-pretty">
                    Nothing matches “{typed.trim()}”.
                </span>
            )}
            {about.map((line) => (
                <span key={line} className="text-pretty text-muted-foreground">
                    {line}
                </span>
            ))}
        </div>
    )
}

// Whether a media query matches, as it changes
function useMatches(query: string) {
    return useSyncExternalStore(
        (changed) => {
            const media = window.matchMedia(query)
            media.addEventListener("change", changed)
            return () => media.removeEventListener("change", changed)
        },
        () => window.matchMedia(query).matches
    )
}
