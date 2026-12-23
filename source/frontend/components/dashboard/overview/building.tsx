import { useRouter } from "@tanstack/react-router"
import { cn } from "cn"
import { useId, useState } from "react"
import { Input } from "@/frontend/components/primitives/input"
import { Label } from "@/frontend/components/primitives/label"
import type { Area } from "@/utilities/permissions"
import { Card, card, Section } from "../layout"
import { ADMIN_HOME, ADMIN_NAVIGATION } from "../navigation"
import { PromptChip } from "../prompt"
import { PartSection } from "../settings/part"
import { trackName } from "../track"
import { APP_OVERVIEW } from "./app"
import { isEmpty } from "./parts"

// How a new page of the admin is built: it comes with the team, in
// Settings, and everyone's own account, and every other section is the
// business's own, which Claude Code builds when it's asked, a prompt each
// (../prompt.tsx). The Overview says so while this app lists nothing on it
// (./app.ts), and Settings always does, as Build a new page
// (../settings/screen.tsx), so it's still found once the Overview is the
// business's.

/** Something the app already has, which a section would show. */
type Suggestion = {
    name: string
    what: string
    prompt: string
    // Where it would show: a page for an area, at the address one would
    // have, or the Overview itself. Once a section in the sidebar shows the
    // area, or there's a page at the address, in the sidebar or not, or the
    // Overview shows anything, or there's no Overview, the suggestion goes
    where: { area: Area; page: string } | "overview"
}

const SUGGESTIONS: readonly Suggestion[] = [
    {
        name: "Files",
        what: "The team's files already have routes in the API: folders, uploads straight to the bucket, links to send and a Trash. A section gives them a screen.",
        prompt: "Add a Files section to the admin, on the routes in source/backend/files/",
        where: { area: "files", page: "/admin/files" }
    },
    {
        name: "Workflows",
        what: "The background work already runs in the server, and keeps every run in the database. A section shows each run as it goes, its steps, and what went wrong where one failed.",
        prompt: "Add a Workflows section to the admin that shows the runs from /api/workflows as they run, with a way to run a failed one again",
        where: { area: "workflows", page: "/admin/workflows" }
    },
    {
        name: "This week's visits",
        what: "Every page of the site already counts its visits, in the app's own database. The Overview could show how many came this week, and from where.",
        prompt: "Show this week's visits on the admin's Overview: how many, and where they came from",
        where: "overview"
    }
]

/**
 * The suggestions there's still a place for, with nothing there yet.
 * `hasPage` says whether the app has a page at an address: one the sidebar
 * leaves out is built all the same, so it's never suggested.
 */
export function suggestionsWith(hasPage: (address: string) => boolean) {
    return SUGGESTIONS.filter(({ where }) => {
        if (where === "overview") {
            return ADMIN_HOME === undefined && isEmpty(APP_OVERVIEW)
        } else {
            return (
                !hasPage(where.page) &&
                !ADMIN_NAVIGATION.some(({ sections }) =>
                    sections.some((section) => section.area === where.area)
                )
            )
        }
    })
}

// What it's called in both places, and what it says of itself
const BUILDING = {
    title: "Build a new page",
    note: "A page of your own, for something you keep track of. Ask Claude Code for it: it builds the page and puts it live."
}

/** How to build a page, as a part of the Overview while there's none. */
export function BuildOnOverview() {
    return (
        <>
            <Section {...BUILDING}>
                <NewSection />
            </Section>
            <Suggestions />
        </>
    )
}

/** How to build a page, as Settings opens it. */
export function BuildNewPage() {
    return (
        <>
            <PartSection {...BUILDING}>
                <NewSection />
            </PartSection>
            <Suggestions />
        </>
    )
}

/** What Settings' list says of it. */
export function BuildLine() {
    return "Ask Claude Code for one"
}

// What the app already has that a page would show, a prompt each
function Suggestions() {
    const { routesByPath } = useRouter()
    const suggestions = suggestionsWith((address) => address in routesByPath)
    if (suggestions.length === 0) {
        return null
    }
    return (
        <Section title="Start from what the app already has">
            <ul className={cn(card, "flex flex-col divide-y")}>
                {suggestions.map((suggestion) => (
                    <li
                        key={suggestion.name}
                        className="flex flex-col gap-2.5 px-4 py-4 sm:px-5"
                    >
                        <div className="flex flex-col gap-1">
                            <h3 className="font-medium text-sm">
                                {suggestion.name}
                            </h3>
                            <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                                {suggestion.what}
                            </p>
                        </div>
                        <PromptChip
                            track={trackName(
                                "building-suggestion",
                                suggestion.name
                            )}
                            prompt={suggestion.prompt}
                        />
                    </li>
                ))}
            </ul>
        </Section>
    )
}

// A section of the business's own, from what it keeps track of: the
// prompt that has Claude Code build it, which copies itself
function NewSection() {
    const id = useId()
    const [keeps, setKeeps] = useState("")
    const typed = keeps.trim() || "customers"
    // "Bookings" reads as "bookings" in the sentence; "SEO audits" stays
    const word = /^[A-Z][a-z]/.test(typed)
        ? `${typed.slice(0, 1).toLowerCase()}${typed.slice(1)}`
        : typed
    const prompt = `Add a section to the admin for our ${word}: a list of them, with each one's details, kept in the app's database`

    return (
        <Card padded className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
                <Label htmlFor={id}>What should it keep track of?</Label>
                <Input
                    id={id}
                    value={keeps}
                    onChange={(event) => setKeeps(event.target.value)}
                    placeholder="customers"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={60}
                    className="h-10 sm:max-w-xs"
                />
            </div>
            <div className="flex flex-col gap-2">
                <p className="text-muted-foreground text-sm">
                    Then give this to Claude Code:
                </p>
                <PromptChip track="building-copy-section" prompt={prompt} />
            </div>
        </Card>
    )
}
