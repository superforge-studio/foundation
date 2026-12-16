import { cn } from "cn"
import { Search } from "lucide-react"
import {
    createContext,
    type ReactNode,
    useContext,
    useEffect,
    useState
} from "react"
import { Button } from "@/frontend/components/primitives/button"
import { Keys } from "@/frontend/components/primitives/kbd"
import { track } from "@/frontend/visitors"
import { PaletteDialog } from "./dialog"
import { holdKeyboard } from "./keyboard"
import {
    insideAnotherDialog,
    isPaletteChord,
    paletteKeys,
    usesCommandKey
} from "./keys"
import type { PaletteFrame } from "./template"

// The palette: one box that searches everything there is in the admin,
// opened with ⌘K (Ctrl+K off a Mac) from anywhere, typing in a field
// included, from the box at the top of the sidebar, or on a phone from
// Search beside a screen's title. It lists the admin's screens, Settings,
// your account and logging out (./template.ts), then this app's own
// (./app.ts): what it lists in the browser, like what was opened lately,
// and what its searches find on the server as typing pauses. It's mounted
// with the frame, so opening it is a state change and it's there at once.
// README.md, beside the folder, has how an app adds to it.

type Opener = {
    open: () => void
    // Whether the shortcut is ⌘K, or Ctrl+K
    command: boolean
}

const PaletteContext = createContext<Opener | null>(null)

/**
 * The palette for everything under it, which the box and Search open, and
 * ⌘K or Ctrl+K from anywhere: `frame` is what the admin shows whoever's
 * logged in, the sections their role may read among it.
 */
export function PaletteProvider({
    frame,
    children
}: {
    frame: PaletteFrame
    children: ReactNode
}) {
    const [open, setOpen] = useState(false)
    // The admin is drawn in the browser alone (routes/admin/route.tsx)
    const [command] = useState(() => usesCommandKey(navigator.userAgent))

    useEffect(() => {
        function onKeyDown(event: KeyboardEvent) {
            if (
                !isPaletteChord(event, command) ||
                insideAnotherDialog(event.target)
            ) {
                return
            }
            // Ahead of the browser's own ⌘K, like Firefox's web search
            event.preventDefault()
            setOpen((was) => !was)
            track("palette-keys")
        }
        // Caught on its way down, so a field that keeps its keys to
        // itself still lets the shortcut through
        window.addEventListener("keydown", onKeyDown, { capture: true })
        return () =>
            window.removeEventListener("keydown", onKeyDown, { capture: true })
    }, [command])

    return (
        <PaletteContext.Provider value={{ open: () => setOpen(true), command }}>
            {children}
            <PaletteDialog open={open} onOpenChange={setOpen} frame={frame} />
        </PaletteContext.Provider>
    )
}

/**
 * The box at the top of a computer's sidebar that opens the palette, with
 * its keys where there's a keyboard to press them on. It looks like a
 * search field and opens one. Nothing outside `PaletteProvider`.
 */
export function PaletteBox() {
    const palette = useContext(PaletteContext)
    if (palette === null) {
        return null
    }
    const keys = paletteKeys(palette.command)
    return (
        <button
            data-track="palette-box"
            type="button"
            aria-haspopup="dialog"
            aria-keyshortcuts={keys.aria}
            onClick={palette.open}
            className="flex h-8 w-full items-center gap-2 rounded-lg border bg-background px-2.5 text-muted-foreground text-sm shadow-xs outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-10"
        >
            <Search aria-hidden className="size-4 shrink-0" />
            <span className="truncate">Search…</span>
            <Keys keys={keys.shown} className="ml-auto pointer-coarse:hidden" />
        </button>
    )
}

/**
 * Search, beside a screen's title on a phone, which has no sidebar to put
 * the box in: it opens the palette over the whole screen. Nothing from
 * `md`, where the box is, or outside `PaletteProvider`.
 */
export function PaletteButton({ className }: { className?: string }) {
    const palette = useContext(PaletteContext)
    if (palette === null) {
        return null
    }
    return (
        <Button
            data-track="palette-search"
            variant="ghost"
            size="icon"
            aria-label="Search"
            aria-haspopup="dialog"
            aria-keyshortcuts={paletteKeys(palette.command).aria}
            onClick={() => {
                // iOS brings its keyboard up only for a field focused in
                // the tap itself, and the palette's is a render away
                holdKeyboard()
                palette.open()
            }}
            className={cn("md:hidden", className)}
        >
            <Search aria-hidden />
        </Button>
    )
}
