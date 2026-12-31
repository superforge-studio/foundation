import { useMutation } from "@tanstack/react-query"
import { useLocation } from "@tanstack/react-router"
import { CircleUser, LogOut, Settings } from "lucide-react"
import { logOut } from "@/frontend/queries/auth"
import { isAt } from "../phone"
import type { Navigation } from "../shell"
import type { PaletteGroup, PaletteItem } from "./items"

// The template's part of the palette: the admin's screens and Settings,
// to go to, each part of Settings once something's typed, and your account
// and logging out, after whatever the app's searches find (./items.ts,
// `place`). A screen has no keys of its own to
// go to it: the palette is the one shortcut, and typing its name is the
// rest of the way.

/** What the admin shows whoever's logged in, which the palette lists. */
export type PaletteFrame = {
    // The sections their role may read, in their groups (`shownTo`)
    navigation: Navigation
    // The parts of Settings their role may read, as it lists them
    // (`settingsShownTo`): none, and there's no Settings to go to
    settings: readonly PaletteSettingsPart[]
    // Their account's address
    account: string
}

/** A part of Settings, as far as the palette lists it. */
export type PaletteSettingsPart = {
    key: string
    name: string
    also_called?: readonly string[]
}

/**
 * The sections as the palette lists them, each found by its name first,
 * then by its own `keywords`, then by its group's name, like "Customers",
 * then by its phone tab's (`tab_name`), last so a section with one keeps
 * its place among its group's.
 */
export function screensIn(
    navigation: Navigation,
    pathname: string
): PaletteItem[] {
    return navigation.flatMap(({ group, sections }) =>
        sections.map((section) => ({
            id: section.to,
            title: section.name,
            keywords: [
                ...(section.keywords ?? []),
                ...(group === undefined ? [] : [group]),
                ...(section.tab_name === undefined ? [] : [section.tab_name])
            ],
            icon: section.icon,
            href: section.to,
            current: isAt(section, pathname),
            track: "palette-screen"
        }))
    )
}

/**
 * The parts of Settings as the palette lists them, each found by its name,
 * by "Settings", which lists them all, and by what else it's called, like
 * the name it had before. `open` is the key of the one that's open.
 */
export function settingsPartsIn(
    parts: readonly PaletteSettingsPart[],
    open: string | undefined
): PaletteItem[] {
    return parts.map((part) => ({
        id: part.key,
        title: part.name,
        keywords: ["Settings", ...(part.also_called ?? [])],
        icon: Settings,
        href: `/admin/settings?part=${part.key}`,
        current: part.key === open,
        track: "palette-settings-part"
    }))
}

/** The template's groups: Go to, Settings' parts, then You. */
export function useTemplatePalette(frame: PaletteFrame): PaletteGroup[] {
    const pathname = useLocation({ select: (location) => location.pathname })
    const open = useLocation({ select: (location) => location.search.part })
    const leave = useMutation(logOut)

    const screens = screensIn(frame.navigation, pathname)
    const settings =
        frame.settings.length === 0
            ? []
            : [
                  {
                      id: "settings",
                      title: "Settings",
                      icon: Settings,
                      href: "/admin/settings",
                      current: isAt({ to: "/admin/settings" }, pathname),
                      track: "palette-settings"
                  }
              ]

    return [
        { key: "go-to", heading: "Go to", items: [...screens, ...settings] },
        {
            key: "settings",
            heading: "Settings",
            onceTyped: true,
            items: settingsPartsIn(
                frame.settings,
                isAt({ to: "/admin/settings" }, pathname) ? open : undefined
            )
        },
        {
            key: "you",
            heading: "You",
            place: "after",
            items: [
                {
                    id: "account",
                    title: "Your account",
                    keywords: [
                        "Profile",
                        "Notifications",
                        "API tokens",
                        "Connected apps",
                        "Claude",
                        "Logged in"
                    ],
                    icon: CircleUser,
                    href: frame.account,
                    current: isAt({ to: frame.account, exact: true }, pathname),
                    track: "palette-account"
                },
                {
                    id: "log-out",
                    title: "Log out",
                    keywords: ["Sign out"],
                    icon: LogOut,
                    confirm: "Log out?",
                    run: () => leave.mutateAsync(),
                    track: "palette-log-out"
                }
            ]
        }
    ]
}
