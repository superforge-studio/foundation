import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { Ellipsis, type LucideIcon } from "lucide-react"
import {
    createContext,
    type Dispatch,
    type ReactNode,
    type SetStateAction,
    useContext,
    useLayoutEffect,
    useState
} from "react"
import {
    Sheet,
    SheetContent,
    SheetHeader,
    SheetTitle,
    SheetTrigger
} from "@/frontend/components/primitives/sheet"
import { BusinessMark } from "@/frontend/components/site/business-mark"
import type { Section } from "./shell"
import { navTrack } from "./track"

// The dashboard's frame on a phone, below 768 pixels: no bar across the
// top, since every screen draws its own heading, and tabs along the
// bottom, the few sections the team opens on a phone, then More, a sheet
// with every section, the account and the gear. The frame
// (./shell.tsx) draws it, and hides it while a screen has the bottom edge
// to itself, like a detail in `Panes`. README.md, beside this file, has
// how an app picks its tabs.

/** The most sections a phone's tabs hold, before More. */
const MOST_TABS = 4

/** How many sections the tabs hold when no section shown is marked. */
const UNMARKED_TABS = 3

/**
 * A phone's tabs, in the sidebar's order: the sections marked `phone`, the
 * first four of them, or, when none of those shown is marked, the first
 * three, so a dashboard that marks nothing still has some. One marked
 * `"if-room"`, as the Overview is, is a tab only while the others leave it
 * a place, so it never takes one from a section the app chose. Given the
 * sections someone's role may read (`shownTo`), so a marked section they
 * can't see leaves its place to the next.
 */
export function phoneTabs<Shown extends { phone?: true | "if-room" }>(
    navigation: readonly { group?: string; sections: readonly Shown[] }[]
): readonly Shown[] {
    const sections = navigation.flatMap((group) => group.sections)
    const marked = sections.filter((section) => section.phone === true)
    if (marked.length === 0) {
        return sections.slice(0, UNMARKED_TABS)
    }
    const tabs = new Set(
        [
            ...marked,
            ...sections.filter((section) => section.phone === "if-room")
        ].slice(0, MOST_TABS)
    )
    return sections.filter((section) => tabs.has(section))
}

/**
 * Whether an address is a section's: its own, or one under it, segment by
 * segment, unless the section is `exact`. The same as its link's current
 * look, which the router decides.
 */
export function isAt(
    section: { to: string; exact?: boolean },
    pathname: string
) {
    const here = withoutTrailingSlash(pathname)
    const there = withoutTrailingSlash(section.to)
    if (section.exact === true) {
        return here === there
    } else {
        return here === there || here.startsWith(`${there}/`)
    }
}

function withoutTrailingSlash(path: string) {
    if (path.length > 1 && path.endsWith("/")) {
        return path.slice(0, -1)
    } else {
        return path
    }
}

// What hides the tabs: a count, so two screens' hiding, or one's hiding
// as the next starts its own, never leaves them hidden or shown wrongly
const TabsHidden = createContext<Dispatch<SetStateAction<number>> | undefined>(
    undefined
)

/**
 * The frame's count of what hides a phone's tabs, and the context that
 * lets a screen add to it (`useHidePhoneTabs`). The frame draws the tabs
 * while it's 0.
 */
export function usePhoneTabsHidden() {
    const [hiding, setHiding] = useState(0)
    return { hidden: hiding > 0, Provider: TabsHidden.Provider, setHiding }
}

/**
 * Hides a phone's tabs while `hide`, so a screen whose phone layout has a
 * bottom of its own, like a reply box under a conversation, sits at the
 * bottom of the screen, above an iPhone's home indicator, which it keeps
 * clear of by `env(safe-area-inset-bottom)` as the tabs do. `Panes` calls it
 * for its detail, which pads for it. Outside the frame, it does nothing.
 */
export function useHidePhoneTabs(hide: boolean) {
    const setHiding = useContext(TabsHidden)
    // Before the screen is painted, so the tabs never show under it for a
    // frame
    useLayoutEffect(() => {
        if (!hide || setHiding === undefined) {
            return
        }
        setHiding((hiding) => hiding + 1)
        return () => setHiding((hiding) => hiding - 1)
    }, [hide, setHiding])
}

/**
 * A phone's tabs along the bottom: each tab's icon over its name, the
 * short one it has for a tab (`tab_name`) or else its own, then More, which
 * opens a sheet of `sections`, every one in its groups, in the box they
 * scroll in (`SectionsBox`), with `foot` under them, the account and the
 * gear. Each is given `close`, for its links to call as they're followed,
 * the current page's too. More looks current when the address is none of
 * the tabs'.
 */
export function PhoneTabs({
    tabs,
    pathname,
    sections,
    foot
}: {
    tabs: readonly Section[]
    pathname: string
    sections: (close: () => void) => ReactNode
    foot: (close: () => void) => ReactNode
}) {
    const [more, setMore] = useState(false)
    const elsewhere = !tabs.some((section) => isAt(section, pathname))
    const close = () => setMore(false)

    return (
        <nav
            aria-label="Dashboard"
            className="flex shrink-0 border-t bg-sidebar pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:hidden"
        >
            {tabs.map((section) => (
                <Link
                    data-track={navTrack(section.to)}
                    key={section.to}
                    to={section.to}
                    activeOptions={{
                        exact: section.exact ?? false,
                        includeSearch: false
                    }}
                    className={TAB}
                >
                    <TabFace
                        icon={section.icon}
                        name={section.tab_name ?? section.name}
                        current={isAt(section, pathname)}
                    />
                </Link>
            ))}
            <Sheet open={more} onOpenChange={setMore}>
                <SheetTrigger data-track="nav-more" className={TAB}>
                    <TabFace icon={Ellipsis} name="More" current={elsewhere} />
                </SheetTrigger>
                <SheetContent
                    side="bottom"
                    className="max-h-[85dvh] gap-0 rounded-t-xl pb-[env(safe-area-inset-bottom)]"
                >
                    {/* As tall as one with a title's in it, since the mark is
                        shorter, so the X is level with the mark */}
                    <SheetHeader className="border-b py-5 pr-14">
                        <SheetTitle className="sr-only">More</SheetTitle>
                        <BusinessMark />
                    </SheetHeader>
                    {sections(close)}
                    <div className="flex items-center gap-1 border-t p-2">
                        {foot(close)}
                    </div>
                </SheetContent>
            </Sheet>
        </nav>
    )
}

// A tab, a link's or More's: as wide as its share of the bar, and at least
// 44 pixels tall, as a finger needs. Its name has all of its width, so one
// as long as "Conversations" fits beside three others and More from 360
// pixels wide
const TAB =
    "flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 pt-1.5 pb-1 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"

// A tab's icon, in a pill that's lit while it's current, over its name,
// cut short rather than wrapped when it's long. Neither is ever wider than
// the tab, however large someone has set their text
function TabFace({
    icon: Icon,
    name,
    current
}: {
    icon: LucideIcon
    name: string
    current: boolean
}) {
    return (
        <>
            <span
                aria-hidden
                className={cn(
                    "flex h-7 w-12 max-w-full items-center justify-center rounded-full transition-colors",
                    current &&
                        "bg-background text-foreground shadow-xs ring-1 ring-border"
                )}
            >
                <Icon className="size-[1.125rem]" />
            </span>
            <span
                className={cn(
                    "max-w-full truncate text-[0.6875rem] leading-tight tracking-tight",
                    current && "font-medium text-foreground"
                )}
            >
                {name}
            </span>
        </>
    )
}
