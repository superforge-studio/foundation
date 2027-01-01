import { Link, type LinkProps, useLocation } from "@tanstack/react-router"
import { cn } from "cn"
import {
    ArrowLeft,
    ChevronRight,
    type LucideIcon,
    Settings
} from "lucide-react"
import {
    createContext,
    type ReactNode,
    type RefObject,
    useContext,
    useLayoutEffect,
    useRef,
    useState
} from "react"
import { BusinessMark } from "@/frontend/components/site/business-mark"
import { type Area, allows, type Permissions } from "@/utilities/permissions"
import { Screen, ScreenHeader } from "./layout"
import { NewVersion } from "./new-version"
import { PaletteBox } from "./palette/palette"
import {
    isAt,
    PhoneTabs,
    phoneTabs,
    useHidePhoneTabs,
    usePhoneTabsHidden
} from "./phone"
import { SectionsBox } from "./sections-box"
import { navTrack, trackName } from "./track"

// The dashboard's frame: on a computer, a sidebar down the left with its
// sections and, at its foot, who's logged in, which opens their account,
// with a gear beside them, for a role that may read some part of Settings,
// which opens it, under the box that opens the palette, where there is
// one (./palette/); and the screen beside it. On a phone, the screen alone,
// with tabs along the bottom, the sections marked for a phone and More,
// a sheet with every section, the account and the gear (./phone.tsx). A
// list screen splits its part in two, a list and what's chosen from it,
// side by side, as a mail client lays them out (`Panes`), once the
// screen's part of the window, `<main>`, has the room; with less, on a
// phone, a sideways one or an upright iPad, the list and the detail are a
// screen each, the detail without a phone's tabs. The
// admin's sections are in ./navigation.ts, and README.md, beside this
// file, has how a screen is built in it.

/** Classes the dashboard's text buttons share. */
export const textButton =
    "font-medium text-foreground text-sm underline decoration-foreground/40 underline-offset-4 transition-colors hover:decoration-foreground focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
// A part's heading, which ./layout.tsx draws: here too, where screens
// written before it import it from
export { sectionHeading } from "./layout"

/** A dashboard's sections, in groups, which its sidebar moves between. */
export type Navigation = readonly {
    // Its name, over its sections in the sidebar. The first group, the
    // one the dashboard opens on, goes without one
    group?: string
    // Closed until it's opened, for the pages people rarely need. It opens
    // by itself while someone's on one of its pages. It opens by its name,
    // so a group without one is drawn open
    collapsed?: true
    sections: readonly Section[]
}[]

/** One of a dashboard's sections. */
export type Section = {
    to: NonNullable<LinkProps["to"]>
    name: string
    // A shorter name for its tab on a phone, where its own doesn't fit, like
    // "Chats" for Conversations. Only the tab shows it, and the palette finds
    // the section by it too: the sidebar, More and the screen keep `name`
    tab_name?: string
    // Other words the palette finds it by, which aren't shown (./palette/):
    // what it was called before, or what's on it that its name doesn't say
    keywords?: readonly string[]
    icon: LucideIcon
    // The area of the app it shows (utilities/permissions/): someone
    // whose role can't read it doesn't see the section, and opening it
    // anyway shows `NotPermitted`. None for one everyone on the team sees,
    // like the Overview
    area?: Area
    // Current only at its own address, not under it too: the one a
    // dashboard opens on, whose address the others start with
    exact?: boolean
    // One of the few the team opens on a phone: below 768 pixels the
    // frame draws the sections marked so, the first four in the sidebar's
    // order, as tabs along the bottom, and every section under More. With
    // none marked, the tabs are the first three (`phoneTabs`). `"if-room"`,
    // the Overview's own, is a tab only while fewer than four are marked
    phone?: true | "if-room"
    // Where the admin opens, in the Overview's place: one of the app's own
    // sections, the first marked so (`homeOf`). The Overview leaves the
    // sidebar, since /admin is no longer it
    home?: true
}

/**
 * A dashboard's sections that `permissions` may read, in their groups,
 * leaving out a group with none left.
 */
export function shownTo(navigation: Navigation, permissions: Permissions) {
    return navigation
        .map((group) => ({
            ...group,
            sections: group.sections.filter(
                (section) =>
                    section.area === undefined ||
                    allows(permissions, section.area, "read")
            )
        }))
        .filter(({ sections }) => sections.length > 0)
}

/**
 * The address of the section a page is in, or undefined for a page in
 * none, like Settings'.
 */
export function sectionAt(
    sections: readonly Section[],
    pathname: string
): string | undefined {
    return sections.find((section) => isAt(section, pathname))?.to
}

/**
 * The address of the section a dashboard opens on in its home's place:
 * the first marked `home`, or undefined for none.
 */
export function homeOf<Marked extends { to: string; home?: true }>(
    navigation: readonly { group?: string; sections: readonly Marked[] }[]
): Marked["to"] | undefined {
    for (const { sections } of navigation) {
        for (const section of sections) {
            if (section.home === true) {
                return section.to
            }
        }
    }
    return undefined
}

/**
 * Who's logged in, as the sidebar's foot shows them: their name, or their
 * address when they have none, with a line under it, like their role.
 */
export type FramePerson = {
    name: string | null
    email: string | null
    about: string | null
}

/**
 * The frame every screen of the dashboard sits in: its sections, those
 * whose area someone's role can't read left out (`permissions`), and who's
 * logged in, which opens their account (`account`), with, when
 * `settings`, the gear that opens Settings.
 */
export function DashboardFrame({
    person,
    navigation: every_group,
    permissions,
    account,
    settings,
    children
}: {
    person: FramePerson
    navigation: Navigation
    permissions: Permissions
    account: NonNullable<LinkProps["to"]>
    settings: boolean
    children: ReactNode
}) {
    const navigation = shownTo(every_group, permissions)
    const pathname = useLocation({ select: (location) => location.pathname })
    const current = sectionAt(
        navigation.flatMap(({ sections }) => sections),
        pathname
    )
    // What a screen has said hides a phone's tabs (`useHidePhoneTabs`)
    const phone = usePhoneTabsHidden()
    // Whether `<main>` has the room for `Panes` to split (`usePanesSplit`)
    const main = useRef<HTMLElement>(null)
    const split = useRoomToSplit(main)
    // Who's logged in and the gear, at the sidebar's foot and under More
    const foot = (onFollow?: () => void) => (
        <>
            <AccountLink person={person} to={account} onFollow={onFollow} />
            {settings && <SettingsLink onFollow={onFollow} />}
        </>
    )
    return (
        <phone.Provider value={phone.setHiding}>
            {/* The frame is the window, and nothing in it makes the page
                any taller: what's absolutely positioned in a screen with no
                positioned box between it and here, like a screen reader's
                sr-only words, would otherwise sit where it falls in the
                screen's scroll, below the window, and the page would scroll
                past the frame to blank. `relative` makes the frame what
                it's placed in, and `overflow-clip` cuts it off there, without
                the frame becoming something that scrolls */}
            <div
                // What the keyboard's outline goes by here (styles.css)
                data-dashboard=""
                className="relative flex h-dvh min-h-[32rem] flex-col overflow-clip pt-[env(safe-area-inset-top)] md:flex-row"
            >
                {/* A computer's sidebar, and a phone's held sideways,
                    wider by the notch's inset there, so its color runs
                    under the notch and what's in it stays out */}
                <aside className="hidden w-[calc(15rem+env(safe-area-inset-left))] shrink-0 flex-col border-r bg-sidebar pl-[env(safe-area-inset-left)] md:flex">
                    <div className="flex h-14 shrink-0 items-center border-b px-4">
                        <BusinessMark />
                    </div>
                    {/* What opens the palette, where there's one
                        (./palette/) */}
                    <div className="shrink-0 px-2 pt-3 empty:hidden">
                        <PaletteBox />
                    </div>
                    <nav
                        aria-label="Dashboard"
                        className="flex min-h-0 flex-1 flex-col"
                    >
                        <SectionsBox current={current} className="p-2 pt-4">
                            <SectionGroups
                                navigation={navigation}
                                pathname={pathname}
                            />
                        </SectionsBox>
                    </nav>
                    <div className="mt-auto flex items-center gap-1 border-t p-2 pb-safe-2">
                        {foot()}
                    </div>
                </aside>

                {/* Clear of the notch on its right, and on its left too
                    where there's no sidebar to be. `Panes` splits by its
                    width, so what's beside the sidebar decides, not the
                    window: marked `data-split` once it has the room
                    (`split:`, styles.css). Never a container, or a
                    screen's container query with no container of its own
                    to measure, like `@md:`, would measure it */}
                <main
                    ref={main}
                    className="flex min-h-0 min-w-0 flex-1 flex-col pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] md:pl-0"
                >
                    <NewVersion />
                    <Split.Provider value={split}>{children}</Split.Provider>
                </main>

                {/* A phone's tabs, unless a screen has the bottom edge */}
                {!phone.hidden && (
                    <PhoneTabs
                        tabs={phoneTabs(navigation)}
                        pathname={pathname}
                        sections={(close) => (
                            <SectionsBox current={current} className="p-2 pt-3">
                                <SectionGroups
                                    navigation={navigation}
                                    pathname={pathname}
                                    onFollow={close}
                                    roomy
                                />
                            </SectionsBox>
                        )}
                        foot={foot}
                    />
                )}
            </div>
        </phone.Provider>
    )
}

// A dashboard's sections in their groups, each group under its name: the
// sidebar's, and, `roomy`, rows a finger can tap, under a phone's More,
// where following one calls `onFollow`
function SectionGroups({
    navigation,
    pathname,
    roomy = false,
    onFollow
}: {
    navigation: Navigation
    pathname: string
    roomy?: boolean
    onFollow?: () => void
}) {
    return (
        <div className="flex flex-col gap-5">
            {navigation.map(({ group, collapsed, sections }) =>
                collapsed === true && group !== undefined ? (
                    <ClosedGroup
                        key={group}
                        name={group}
                        current={sectionAt(sections, pathname)}
                        roomy={roomy}
                    >
                        <SectionLinks
                            sections={sections}
                            roomy={roomy}
                            onFollow={onFollow}
                        />
                    </ClosedGroup>
                ) : (
                    <div key={group ?? sections[0]?.to}>
                        {group !== undefined && (
                            // layout-exception: a group's name in the sidebar, not a part of a screen
                            <h2 className="px-2.5 pb-1.5 font-medium text-muted-foreground text-xs">
                                {group}
                            </h2>
                        )}
                        <SectionLinks
                            sections={sections}
                            roomy={roomy}
                            onFollow={onFollow}
                        />
                    </div>
                )
            )}
        </div>
    )
}

// A group's sections, each a link to its page
function SectionLinks({
    sections,
    roomy,
    onFollow
}: {
    sections: readonly Section[]
    roomy: boolean
    onFollow?: () => void
}) {
    return (
        <div className="flex flex-col gap-0.5">
            {sections.map((section) => (
                <Link
                    data-track={navTrack(section.to)}
                    key={section.to}
                    to={section.to}
                    // Its page is its page whatever it's showing, like a
                    // form its address opens
                    activeOptions={{
                        exact: section.exact ?? false,
                        includeSearch: false
                    }}
                    onClick={onFollow}
                    className={cn(
                        "flex items-center gap-2.5 rounded-md px-2.5 text-muted-foreground text-sm transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:font-medium aria-[current=page]:text-foreground",
                        roomy
                            ? "min-h-11 aria-[current=page]:bg-muted"
                            : "py-1.5 pointer-coarse:min-h-10 aria-[current=page]:bg-background aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border"
                    )}
                >
                    <section.icon aria-hidden className="size-4 shrink-0" />
                    {section.name}
                </Link>
            ))}
        </div>
    )
}

// A group that's closed until it's opened, by its name (`collapsed`).
// `current` is the address of its section that's open, if one is: it opens
// by itself as someone arrives at one, and closes as they leave. Anywhere
// else it stays as they left it
function ClosedGroup({
    name,
    current,
    roomy,
    children
}: {
    name: string
    current: string | undefined
    roomy: boolean
    children: ReactNode
}) {
    const [open, setOpen] = useState(current !== undefined)
    // Set as it's drawn, not in an effect, so it's open by the time the
    // box it's in scrolls to the page (`SectionsBox`)
    const [last, setLast] = useState(current)
    if (last !== current) {
        setLast(current)
        setOpen(current !== undefined)
    }
    return (
        <details
            open={open}
            onToggle={(event) => setOpen(event.currentTarget.open)}
            className="group/closed"
        >
            <summary
                data-track={trackName("nav-group", name)}
                className={cn(
                    "flex cursor-pointer select-none list-none items-center gap-1 rounded-md px-2.5 font-medium text-muted-foreground text-xs transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden",
                    roomy ? "min-h-11" : "min-h-7 pointer-coarse:min-h-10"
                )}
            >
                {name}
                <ChevronRight
                    aria-hidden
                    className="size-3.5 transition-transform group-open/closed:rotate-90 motion-reduce:transition-none"
                />
            </summary>
            {children}
        </details>
    )
}

// Who's logged in, which opens their account: their initials, their name
// and the line under it, like their role. Its current look is a section's
// in the sidebar. Following it calls `onFollow`, which closes a phone's
// More
function AccountLink({
    person,
    to,
    onFollow
}: {
    person: FramePerson
    to: NonNullable<LinkProps["to"]>
    onFollow?: () => void
}) {
    const name = person.name ?? person.email ?? "Your account"
    return (
        <Link
            data-track="nav-account"
            to={to}
            activeOptions={{ exact: true }}
            onClick={onFollow}
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md p-1.5 text-sm transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:bg-background aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border"
        >
            <span
                aria-hidden
                className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary font-medium text-primary-foreground text-xs uppercase"
            >
                {initials(person)}
            </span>
            <span className="flex min-w-0 flex-col leading-tight">
                <span className="truncate font-medium">{name}</span>
                {person.about !== null && (
                    <span className="truncate text-muted-foreground text-xs">
                        {person.about}
                    </span>
                )}
            </span>
        </Link>
    )
}

// The gear beside who's logged in, which opens Settings, drawn as a
// section of the sidebar is while it's open: a finger's size on a phone
function SettingsLink({ onFollow }: { onFollow?: () => void }) {
    return (
        <Link
            data-track="nav-settings"
            to="/admin/settings"
            aria-label="Settings"
            title="Settings"
            onClick={onFollow}
            className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:bg-background aria-[current=page]:text-foreground aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border md:size-10"
        >
            <Settings aria-hidden className="size-4" />
        </Link>
    )
}

/** One or two letters for someone: their name's, or their address's. */
export function initials(person: {
    name: string | null
    email: string | null
}) {
    const words = (person.name ?? "").split(/\s+/).filter((word) => word !== "")
    const first = words[0]
    const last = words.length > 1 ? words[words.length - 1] : undefined
    if (first === undefined) {
        return (person.email ?? "?").slice(0, 1)
    } else {
        return `${first.slice(0, 1)}${last?.slice(0, 1) ?? ""}`
    }
}

/**
 * The two panes of a list screen: the list, and the detail of what's
 * chosen, side by side from `md` once `<main>` is 46rem wide (`split:`,
 * styles.css). With less room, on a phone, a phone held sideways or an
 * upright iPad, only one shows: the list until something is chosen, then
 * its detail, with the way back (`BackToList`), and on a phone without the
 * tabs, so a
 * detail with a bar of its own, like a reply box, sits at the bottom. The
 * detail pads itself above an iPhone's home indicator, as the tabs did, so
 * that bar and the end of what scrolls stay clear of it, and a bar in it
 * pads by nothing of the kind itself, or it would pad twice. The list
 * pads too where a phone's tabs aren't, from `md`. `slim` is for a list
 * that's only names, like Settings' parts: beside the detail it's a
 * sidebar's width, not a list of rows', and each detail opens at its top,
 * wherever the last was scrolled to (`scrollToTopSelectors`, router.tsx).
 */
export function Panes({
    list,
    detail,
    chosen,
    slim = false
}: {
    list: ReactNode
    detail: ReactNode
    chosen: boolean
    slim?: boolean
}) {
    useHidePhoneTabs(chosen)
    return (
        <div className="flex min-h-0 flex-1">
            <div
                className={cn(
                    "min-h-0 w-full flex-col border-r bg-sidebar split:flex split:shrink-0 md:pb-[env(safe-area-inset-bottom)]",
                    slim ? "split:w-52" : "split:w-[22rem]",
                    chosen ? "hidden" : "flex"
                )}
            >
                {list}
            </div>
            <div
                data-opens-at-top={slim ? "" : undefined}
                className={cn(
                    "relative min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)] split:block",
                    chosen ? "block" : "hidden"
                )}
            >
                {detail}
            </div>
        </div>
    )
}

/**
 * The way back to the list from a detail, where `Panes` shows one at a
 * time: gone once it splits.
 */
export function BackToList({
    to,
    children
}: {
    to: NonNullable<LinkProps["to"]>
    children: string
}) {
    return (
        <Link
            data-track="nav-back"
            to={to}
            // The list's own address, without what's chosen from it
            activeOptions={{ exact: true }}
            className="flex w-fit items-center gap-1.5 text-muted-foreground text-sm hover:text-foreground focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring split:hidden"
        >
            <ArrowLeft aria-hidden className="size-4" />
            {children}
        </Link>
    )
}

/**
 * How wide `<main>` is, at least, in rem, for `Panes` to show the list and
 * the detail side by side, from `md`. The frame measures `<main>` against
 * it, for code (`usePanesSplit`) and for the layout, marking `<main>`
 * `data-split`, which the `split:` variant reads (styles.css).
 */
export const SPLIT_REM = 46

// Tailwind's `md`, from which the frame has the sidebar and no tabs, and
// below which `Panes` shows one pane at a time however wide `<main>` is
const WIDE = "(width >= 48rem)"

/**
 * Whether `Panes` splits: from `md` (`wide`), once `<main>`, `width`
 * pixels wide, is `SPLIT_REM`.
 */
export function splits({
    wide,
    width,
    rem
}: {
    wide: boolean
    width: number
    rem: number
}) {
    return wide && width >= SPLIT_REM * rem
}

// Whether `<main>` has the room for `Panes` to split, as the frame
// measures it. Outside the frame there's no `<main>` to split by, and
// `split:` never applies, so it's false
const Split = createContext(false)

/**
 * Whether `Panes` shows the list and the detail side by side, for code
 * that does something different by it, like a detail that slides in when
 * it takes the list's place and only fades in beside it. A class says the
 * same with `split:`, which is what the layout uses. It follows `<main>`'s
 * width as it changes.
 */
export function usePanesSplit() {
    return useContext(Split)
}

// `<main>`'s width inside its padding, against `SPLIT_REM`, from `md`:
// measured before the frame is first painted, and again whenever it
// changes, as the window does, or the device turns. Crossing `md` changes
// it too, as the sidebar comes or goes. `data-split` is set on `<main>`
// here, not drawn by React, so the layout follows in the frame it's
// measured in, before that's painted; code follows it a moment later
function useRoomToSplit(main: RefObject<HTMLElement | null>) {
    const [split, setSplit] = useState(false)
    useLayoutEffect(() => {
        const element = main.current
        if (element === null) {
            return
        }
        const measure = () => {
            const style = getComputedStyle(element)
            const width =
                element.getBoundingClientRect().width -
                Number.parseFloat(style.paddingLeft) -
                Number.parseFloat(style.paddingRight)
            const rem = Number.parseFloat(
                getComputedStyle(document.documentElement).fontSize
            )
            const room = splits({
                wide: window.matchMedia(WIDE).matches,
                width,
                rem
            })
            element.toggleAttribute("data-split", room)
            setSplit(room)
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(element)
        return () => observer.disconnect()
    }, [main])
    return split
}

/**
 * What a section shows someone whose role can't read its area: why, and
 * who can change that. The API refuses them whatever this shows.
 */
export function NotPermitted({ name }: { name: string }) {
    return (
        <Screen>
            <CannotSee name={name} />
        </Screen>
    )
}

/**
 * What `NotPermitted` says, for a part of a screen their role can't read,
 * in its place: `level={2}` beside a list, as `ScreenHeader` takes it.
 */
export function CannotSee({
    name,
    level = 1
}: {
    name: string
    level?: 1 | 2
}) {
    return (
        <>
            <ScreenHeader
                level={level}
                title={`Your role can't see ${name}`}
                description="If you need it, ask the owner to change what your role can see."
            />
            <Link
                data-track="not-permitted-role"
                to="/admin/account"
                className={cn(textButton, "w-fit")}
            >
                See what your role can do
            </Link>
        </>
    )
}

/**
 * A page of the admin that isn't there, in the admin's own frame, with the
 * way back: what routes/admin/route.tsx answers for an address under it
 * that's no page. Anywhere else, the site's own not-found page answers
 * (components/states/not-found.tsx).
 */
export function AdminNotFound() {
    return (
        <Screen>
            <ScreenHeader
                title="There's nothing here"
                description="No page of the admin is at this address."
            />
            <Link
                data-track="admin-not-found-back"
                to="/admin"
                className={cn(textButton, "w-fit")}
            >
                Back to the admin
            </Link>
        </Screen>
    )
}

/**
 * A screen that isn't a list, as screens written before ./layout.tsx
 * draw one: `Screen` now, which new screens use.
 */
export function SinglePane({ children }: { children: ReactNode }) {
    return <Screen>{children}</Screen>
}

/**
 * What a list says while it loads: rows to come, not a spinner, each as
 * wide as the ones that take its place.
 */
export function ListLoading() {
    return (
        <div aria-hidden className="flex flex-col gap-2 p-2">
            {[0, 1, 2, 3].map((row) => (
                <div
                    key={row}
                    className="h-11 animate-pulse rounded-md bg-muted motion-reduce:animate-none"
                />
            ))}
        </div>
    )
}

/** What a screen says when the API couldn't answer it. */
export function CouldNotLoad({
    what,
    onRetry
}: {
    what: string
    onRetry: () => void
}) {
    return (
        <div role="alert" className="flex flex-col gap-2 p-4 text-sm">
            <p className="text-pretty text-destructive">
                {what} didn't load. The server may be restarting.
            </p>
            <button
                data-track="dashboard-retry"
                type="button"
                className={cn(textButton, "w-fit")}
                onClick={onRetry}
            >
                Try again
            </button>
        </div>
    )
}
