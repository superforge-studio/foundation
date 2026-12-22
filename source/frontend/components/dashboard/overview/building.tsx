import { cn } from "cn"
import { useId, useState } from "react"
import { Input } from "@/frontend/components/primitives/input"
import { Label } from "@/frontend/components/primitives/label"
import type { Area } from "@/utilities/permissions"
import { Card, card, Section } from "../layout"
import { ADMIN_NAVIGATION } from "../navigation"
import { PromptChip } from "../prompt"
import { trackName } from "../track"

// How the dashboard is built: it comes with the team, in Settings, and
// everyone's own account, and every other section is the business's own,
// which Claude Code builds when it's asked, a prompt each (../prompt.tsx).
// The Overview says so while this app lists nothing on it (./app.ts), and
// Settings always does (../settings/screen.tsx), so it's still found once
// the Overview is the business's.

/** Something the app already has, which a section would show. */
type Suggestion = {
    name: string
    what: string
    prompt: string
    // The area a section built for it shows: once one in the sidebar does,
    // it's built, and the suggestion goes
    area?: Area
}

const SUGGESTIONS: readonly Suggestion[] = [
    {
        name: "Files",
        what: "The team's files already have routes in the API: folders, uploads straight to the bucket, links to send and a Trash. A section gives them a screen.",
        prompt: "Add a Files section to the admin, on the routes in source/backend/files/",
        area: "files"
    },
    {
        name: "Workflows",
        what: "The background work already runs in the server, and keeps every run in the database. A section shows each run as it goes, its steps, and what went wrong where one failed.",
        prompt: "Add a Workflows section to the admin that shows the runs from /api/workflows as they run, with a way to run a failed one again",
        area: "workflows"
    },
    {
        name: "This week's visits",
        what: "Every page of the site already counts its visits, in the app's own database. The Overview could show how many came this week, and from where.",
        prompt: "Show this week's visits on the admin's Overview: how many, and where they came from"
    }
]

// Whether a section in the sidebar already shows this area
function built(area: Area) {
    return ADMIN_NAVIGATION.some(({ sections }) =>
        sections.some((section) => section.area === area)
    )
}

/** How the dashboard grows: the prompts that have Claude Code build it. */
export function BuildYourDashboard() {
    const suggestions = SUGGESTIONS.filter(
        (suggestion) => suggestion.area === undefined || !built(suggestion.area)
    )
    return (
        <>
            <Section
                title="Build your dashboard"
                note="Each section is a screen here, with routes in the API under it and a table in the database for what it keeps. Ask Claude Code for one: it builds all three and adds the section to the sidebar, in a pull request you merge."
            >
                <NewSection />
            </Section>

            {suggestions.length > 0 && (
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
                                        "overview-suggestion",
                                        suggestion.name
                                    )}
                                    prompt={suggestion.prompt}
                                />
                            </li>
                        ))}
                    </ul>
                </Section>
            )}
        </>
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
                <PromptChip track="overview-copy-section" prompt={prompt} />
            </div>
        </Card>
    )
}
