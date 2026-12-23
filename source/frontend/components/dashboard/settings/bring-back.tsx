import { useId } from "react"
import type { Person } from "@/frontend/queries/users"
import { sectionHeading } from "../layout"
import { CopyPrompt } from "../prompt"
import { textButton } from "../shell"

// Bringing back someone taken off the team, which only the code can do, as
// adding them is: Settings' Team draws it under their row, for whoever may
// change the team. They come back as the person they were, with what they
// did still theirs, when they're listed again with the slug they had
// (backend/users/sync.ts).

/**
 * What has Claude Code list `person` again. Their names, their role and
 * their phone went with their entry, which git still has.
 */
export function bringBackPrompt(
    person: Pick<Person, "name" | "email" | "slug">
) {
    const who =
        person.name === null ? person.email : `${person.name} (${person.email})`
    return `Put ${who} back on the team, in ACCESS.team in source/backend/auth/app.ts, so they can log in to the admin again. List them as they were before they were taken off, which that file's history in git shows, with the same slug, "${person.slug}", so they're the same person here. Say which role they'll have, and open a pull request.`
}

/** How to bring `person` back: the prompt to give Claude Code. */
export function BringBack({
    person,
    onClose
}: {
    person: Person
    onClose: () => void
}) {
    const id = useId()
    const prompt = bringBackPrompt(person)
    return (
        <section
            aria-labelledby={id}
            className="flex w-full flex-col gap-4 rounded-lg border bg-background p-4"
        >
            <div className="flex items-center justify-between gap-3">
                <h3 id={id} className={sectionHeading}>
                    Bring back {person.name ?? person.email}
                </h3>
                <button
                    data-track="settings-bring-back-close"
                    type="button"
                    className={textButton}
                    onClick={onClose}
                >
                    Close
                </button>
            </div>
            <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                Give this to Claude Code. It puts them back on the team, and
                that goes live once its checks pass. They can log in again a few
                minutes later, and what they did before is still under their
                name.
            </p>
            <pre className="whitespace-pre-wrap rounded-lg border bg-muted px-3 py-2.5 text-sm">
                {prompt}
            </pre>
            <CopyPrompt track="settings-bring-back-copy" prompt={prompt} />
        </section>
    )
}
