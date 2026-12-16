import { Link, type LinkProps, useLocation } from "@tanstack/react-router"
import { cn } from "cn"
import { ArrowLeft, type LucideIcon, Settings } from "lucide-react"
import type { ReactNode } from "react"
import { BusinessMark } from "@/frontend/components/site/business-mark"
import { type Area, allows, type Permissions } from "@/utilities/permissions"
import { Screen, ScreenHeader } from "./layout"
import { NewVersion } from "./new-version"
import {
    PhoneTabs,
    phoneTabs,
    useHidePhoneTabs,
    usePhoneTabsHidden
} from "./phone"
import { navTrack } from "./track"

// The dashboard's frame: on a computer, a sidebar down the left with its
// sections and, at its foot, who's logged in, which opens their account,
// with a gear beside them, for a role that may read some part of Settings,
// which opens it; and the screen beside it. On a phone, the screen alone,
// with tabs along the bottom, the sections marked for a phone and More,
// a sheet with every section, the account and the gear (./phone.tsx). A
// list screen splits its part in two, a list and what's chosen from it,
// side by side, as a mail client lays them out (`Panes`); on a phone the
// list and the detail are a screen each, the detail without the tabs. The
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
    sections: readonly Section[]
}[]

/** One of a dashboard's sections. */
export type Section = {
    to: NonNullable<LinkProps["to"]>
    name: string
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
    // none marked, the tabs are the first three (`phoneTabs`)
    phone?: true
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
        .map(({ group, sections }) => ({
            group,
            sections: sections.filter(
                (section) =>
                    section.area === undefined ||
                    allows(permissions, section.area, "read")
            )
        }))
        .filter(({ sections }) => sections.length > 0)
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
    // What a screen has said hides a phone's tabs (`useHidePhoneTabs`)
    const phone = usePhoneTabsHidden()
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
            <div className="relative flex h-dvh min-h-[32rem] flex-col overflow-clip pt-[env(safe-area-inset-top)] md:flex-row">
                {/* A computer's sidebar, and a phone's held sideways,
                    wider by the notch's inset there, so its color runs
                    under the notch and what's in it stays out */}
                <aside className="hidden w-[calc(15rem+env(safe-area-inset-left))] shrink-0 flex-col border-r bg-sidebar pl-[env(safe-area-inset-left)] md:flex">
                    <div className="flex h-14 shrink-0 items-center border-b px-4">
                        <BusinessMark />
                    </div>
                    <nav
                        aria-label="Dashboard"
                        className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2 pt-4"
                    >
                        <SectionGroups navigation={navigation} />
                    </nav>
                    <div className="mt-auto flex items-center gap-1 border-t p-2 pb-safe-2">
                        {foot()}
                    </div>
                </aside>

                {/* Clear of the notch on its right, and on its left too
                    where there's no sidebar to be */}
                <main className="flex min-h-0 min-w-0 flex-1 flex-col pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] md:pl-0">
                    <NewVersion />
                    {children}
                </main>

                {/* A phone's tabs, unless a screen has the bottom edge */}
                {!phone.hidden && (
                    <PhoneTabs
                        tabs={phoneTabs(navigation)}
                        pathname={pathname}
                        sections={(close) => (
                            <SectionGroups
                                navigation={navigation}
                                onFollow={close}
                                roomy
                            />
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
    roomy = false,
    onFollow
}: {
    navigation: Navigation
    roomy?: boolean
    onFollow?: () => void
}) {
    return (
        <div className="flex flex-col gap-5">
            {navigation.map(({ group, sections }) => (
                <div
                    key={group ?? sections[0]?.to}
                    className="flex flex-col gap-0.5"
                >
                    {group !== undefined && (
                        // layout-exception: a group's name in the sidebar, not a part of a screen
                        <h2 className="px-2.5 pb-1 font-medium text-muted-foreground text-xs">
                            {group}
                        </h2>
                    )}
                    {sections.map((section) => (
                        <Link
                            data-track={navTrack(section.to)}
                            key={section.to}
                            to={section.to}
                            activeOptions={{ exact: section.exact ?? false }}
                            onClick={onFollow}
                            className={cn(
                                "flex items-center gap-2.5 rounded-md px-2.5 text-muted-foreground text-sm transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:font-medium aria-[current=page]:text-foreground",
                                roomy
                                    ? "min-h-11 aria-[current=page]:bg-muted"
                                    : "py-1.5 aria-[current=page]:bg-background aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border"
                            )}
                        >
                            <section.icon
                                aria-hidden
                                className="size-4 shrink-0"
                            />
                            {section.name}
                        </Link>
                    ))}
                </div>
            ))}
        </div>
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
 * chosen. On a phone, only one shows: the list until something is chosen,
 * then its detail, with the way back (`BackToList`), and without the tabs,
 * so a detail with a bar of its own, like a reply box, sits at the bottom.
 * The detail pads itself above an iPhone's home indicator, as the tabs
 * did, so that bar and the end of what scrolls stay clear of it, and a bar
 * in it pads by nothing of the kind itself, or it would pad twice.
 */
export function Panes({
    list,
    detail,
    chosen
}: {
    list: ReactNode
    detail: ReactNode
    chosen: boolean
}) {
    useHidePhoneTabs(chosen)
    return (
        <div className="flex min-h-0 flex-1">
            <div
                className={cn(
                    "min-h-0 w-full flex-col border-r bg-sidebar md:flex md:w-[22rem] md:shrink-0 md:pb-[env(safe-area-inset-bottom)]",
                    chosen ? "hidden" : "flex"
                )}
            >
                {list}
            </div>
            <div
                className={cn(
                    "relative min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)] md:block",
                    chosen ? "block" : "hidden"
                )}
            >
                {detail}
            </div>
        </div>
    )
}

/** The way back to the list from a detail, on a phone. */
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
            className="flex w-fit items-center gap-1.5 text-muted-foreground text-sm hover:text-foreground focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring md:hidden"
        >
            <ArrowLeft aria-hidden className="size-4" />
            {children}
        </Link>
    )
}

/**
 * What a section shows someone whose role can't read its area: why, and
 * who can change that. The API refuses them whatever this shows.
 */
export function NotPermitted({ name }: { name: string }) {
    return (
        <Screen>
            <ScreenHeader
                title={`Your role can't see ${name}`}
                description="Each role on the team sees what the app's code gives it, in backend/auth/app.ts. Ask the owner if you need this."
            />
            <Link
                data-track="not-permitted-role"
                to="/admin/account"
                className={cn(textButton, "w-fit")}
            >
                See what your role can do
            </Link>
        </Screen>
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

/** What a list says while it loads: rows to come, not a spinner. */
export function ListLoading() {
    return (
        <div aria-hidden className="flex flex-col gap-2 p-4">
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
