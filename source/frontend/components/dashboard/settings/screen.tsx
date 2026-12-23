import { Link, useLocation } from "@tanstack/react-router"
import { cn } from "cn"
import { ChevronRight } from "lucide-react"
import { useEffect, useRef } from "react"
import { useSession } from "@/frontend/queries/auth"
import type { Permissions } from "@/utilities/permissions"
import { APP_SETTINGS_PARTS } from "../app"
import {
    ListHeader,
    Parts,
    Screen,
    ScreenColumn,
    ScreenHeader
} from "../layout"
import { BuildLine, BuildNewPage } from "../overview/building"
import { SectionsBox } from "../sections-box"
import {
    BackToList,
    CannotSee,
    NotPermitted,
    Panes,
    textButton,
    usePanesSplit
} from "../shell"
import { trackName } from "../track"
import { LiveSettings, PreferencesLine } from "./live"
import { PartAlone } from "./part"
import {
    groupsOf,
    type ListedPart,
    openedBy,
    partsShownTo,
    type SettingsPart
} from "./parts"
import { Team, TeamLine } from "./team"

// Settings, which the gear beside who's logged in opens: what the app runs
// on, a part at a time, each at an address of its own (`?part=team`) and
// each shown to a role that may read its area. On a computer the parts are
// a slim list beside the one that's open, the first until one is chosen;
// on a phone they're the screen, and then the one chosen is, with the way
// back. The template's parts are the team, as the app's code lists it, the
// preferences, which change here at once (./live.tsx), and how to build a
// new page (../overview/building.tsx), and this app's own are among them
// (../app.ts), by the group each names (./parts.ts). Most of what a part
// shows is set in the app's code, so a change there is a prompt for Claude
// Code (../prompt.tsx), and the API answers each part only to a role that
// may read it, whatever this lists.

export type { SettingsPart } from "./parts"

// Every part there is, each group's in the order it lists them: building a
// page goes after whatever the app adds to its group
const SETTINGS: readonly SettingsPart[] = [
    {
        key: "team",
        name: "Team",
        group: "People",
        also_called: ["Roles", "Login link", "Add someone"],
        area: "team",
        Line: TeamLine,
        Part: Team
    },
    {
        key: "preferences",
        name: "Preferences",
        group: "This app",
        also_called: ["Live settings"],
        area: "settings",
        Line: PreferencesLine,
        Part: LiveSettings
    },
    ...APP_SETTINGS_PARTS,
    {
        key: "build",
        name: "Build a new page",
        group: "Add pages",
        also_called: ["Build your dashboard"],
        area: "settings",
        Line: BuildLine,
        Part: BuildNewPage
    }
]

/**
 * The parts of Settings `permissions` may read, as it lists them. With
 * none, there's no gear, and Settings says why.
 */
export function settingsShownTo(permissions: Permissions) {
    return partsShownTo(SETTINGS, permissions)
}

/**
 * The screen: the part the address names (`part`), beside the list of
 * those someone's role may read, or why it can't be opened, or why they
 * see none.
 */
export function SettingsScreen({ part: asked }: { part: string | undefined }) {
    const session = useSession()
    const split = usePanesSplit()
    const hash = useLocation({ select: (location) => location.hash })
    if (session.status !== "logged-in") {
        // routes/admin/route.tsx draws the way in until someone is
        return null
    }
    const { permissions } = session
    const parts = settingsShownTo(permissions)
    const opened = openedBy({ parts: SETTINGS, permissions, asked, hash })
    const [first, ...others] = parts
    if (first === undefined) {
        return <NotPermitted name="Settings" />
    } else if (others.length === 0) {
        return <OnlyPart part={first} refused={refusalOf(opened, 1)} />
    }
    // Beside the list, the first is open until the address names one. Alone,
    // as on a phone, the list is the screen until it does, and `Panes` hides
    // the first: it stays drawn, so what's half typed in it is still there
    // when a tablet is turned and turned back
    const shown =
        opened.kind === "part"
            ? opened.part
            : opened.kind === "none"
              ? first
              : undefined
    const marked = opened.kind === "part" || split ? shown?.key : undefined
    return (
        <Panes
            slim
            chosen={opened.kind !== "none"}
            list={<PartsList parts={parts} shown={marked} slim={split} />}
            detail={
                <ScreenColumn key={shown?.key ?? asked}>
                    <div className="flex min-w-0 flex-col gap-5">
                        <BackToList to="/admin/settings">Settings</BackToList>
                        <Parts>
                            {shown === undefined ? (
                                refusalOf(opened, 2)
                            ) : (
                                <shown.Part />
                            )}
                        </Parts>
                    </div>
                </ScreenColumn>
            }
        />
    )
}

// The one part a role reads: a list of one is no list, so it's the screen,
// and its name the screen's title. A part that draws no `PartSection`, like
// one written before there were any, gets the title and a phone's Search
// from Settings, above it
function OnlyPart({
    part,
    refused
}: {
    part: ListedPart
    refused: ReturnType<typeof refusalOf>
}) {
    return (
        <Screen>
            {refused ?? (
                <>
                    <div className="has-[~*_[data-part-section]]:hidden">
                        <ScreenHeader title="Settings" />
                    </div>
                    <Parts>
                        <PartAlone.Provider value={true}>
                            <part.Part />
                        </PartAlone.Provider>
                    </Parts>
                </>
            )}
        </Screen>
    )
}

// Why an address opens no part, said in its place, or null when it opens
// one or names none
function refusalOf(opened: ReturnType<typeof openedBy>, level: 1 | 2) {
    if (opened.kind === "not-permitted") {
        return <CannotSee name={opened.name} level={level} />
    } else if (opened.kind === "missing") {
        return (
            <>
                <ScreenHeader
                    level={level}
                    title="There's nothing here"
                    description="No part of Settings is at this address."
                />
                <Link
                    data-track="settings-missing-back"
                    to="/admin/settings"
                    activeOptions={{ exact: true }}
                    className={cn(textButton, "w-fit")}
                >
                    Open Settings
                </Link>
            </>
        )
    } else {
        return null
    }
}

// The parts, in their groups. `slim`, beside the one that's open, it's a
// sidebar of their names, its head in line with the admin's own. Otherwise
// it's the screen: each with how it stands, a row a finger can tap
function PartsList({
    parts,
    shown,
    slim
}: {
    parts: readonly ListedPart[]
    shown: string | undefined
    slim: boolean
}) {
    const list = useFocusOnReturn(shown, slim)
    return (
        <>
            {slim ? (
                <div className="flex h-14 shrink-0 items-center border-b px-4.5">
                    {/* layout-exception: the slim list's own title */}
                    <h1 className="font-heading font-semibold text-base tracking-tight">
                        Settings
                    </h1>
                </div>
            ) : (
                <ListHeader title="Settings" />
            )}
            <nav
                ref={list}
                aria-label="Settings"
                className="flex min-h-0 flex-1 flex-col"
            >
                <SectionsBox current={shown} className="p-2 pt-4">
                    <div className="flex flex-col gap-5">
                        {groupsOf(parts).map(({ group, parts: inside }) => (
                            <div key={group}>
                                {/* layout-exception: a group's name in a list, not a part of a screen */}
                                <h2 className="px-2.5 pb-1.5 font-medium text-muted-foreground text-xs">
                                    {group}
                                </h2>
                                <ul className="flex flex-col gap-0.5">
                                    {inside.map((part) => (
                                        <li key={part.key}>
                                            <PartLink
                                                part={part}
                                                shown={shown === part.key}
                                                slim={slim}
                                            />
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ))}
                    </div>
                </SectionsBox>
            </nav>
        </>
    )
}

// Going back to the list puts the focus on the part it came from, since the
// way back that was pressed is gone, so a keyboard goes on from there.
// Beside the open one (`slim`), the list never went away
function useFocusOnReturn(shown: string | undefined, slim: boolean) {
    const list = useRef<HTMLElement>(null)
    const alone = useRef<string>(undefined)
    useEffect(() => {
        if (!slim && shown === undefined && alone.current !== undefined) {
            list.current
                ?.querySelector<HTMLElement>(`[data-part="${alone.current}"]`)
                ?.focus({ preventScroll: true })
        }
        alone.current = slim ? undefined : shown
    }, [shown, slim])
    return list
}

function PartLink({
    part,
    shown,
    slim
}: {
    part: ListedPart
    shown: boolean
    slim: boolean
}) {
    return (
        <Link
            data-track={trackName("settings-open", part.key)}
            data-part={part.key}
            to="/admin/settings"
            search={{ part: part.key }}
            aria-current={shown ? "page" : undefined}
            className={cn(
                "flex items-center gap-3 rounded-md px-2.5 text-sm transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:bg-background aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border",
                slim
                    ? "py-1.5 text-muted-foreground hover:text-foreground pointer-coarse:min-h-10"
                    : "min-h-13 py-2"
            )}
        >
            <span className="flex min-w-0 flex-1 flex-col">
                <span className={slim ? undefined : "truncate"}>
                    {part.name}
                </span>
                {!slim && part.Line !== undefined && (
                    // Room is kept for it until it's known
                    <span className="min-h-4 truncate text-muted-foreground text-xs">
                        <part.Line />
                    </span>
                )}
            </span>
            {!slim && (
                <ChevronRight
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground"
                />
            )}
        </Link>
    )
}
