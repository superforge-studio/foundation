import { useMutation } from "@tanstack/react-query"
import { Link2, Share } from "lucide-react"
import { useId, useState } from "react"
import { Button } from "@/frontend/components/primitives/button"
import { Label } from "@/frontend/components/primitives/label"
import {
    EmailLoginNeeded,
    needsEmailLogin
} from "@/frontend/components/site/email-login-needed"
import { TeamCause } from "@/frontend/components/site/login-form"
import { failureOf } from "@/frontend/queries/failures"
import { makeLoginLink, type Person } from "@/frontend/queries/users"
import type { ApiFailure } from "@/utilities/schemas/failures"
import { sectionHeading } from "../layout"
import { ADMIN_NAVIGATION } from "../navigation"
import { CopyPrompt } from "../prompt"
import { shownTo, textButton } from "../shell"
import { moment } from "../words"

// A login link for someone on the team, to text them, so they're logged in
// with no email to type and no code: Settings' Team draws it under their
// row, for whoever may change the team, and only for someone whose role does
// no more than theirs, as the API checks (backend/users/routes.ts). The link
// is shown once, here, and nothing keeps it.

/**
 * Making a login link for `person`, which opens on a section of the admin
 * they can see, then shows it to copy or share.
 */
export function LoginLink({
    person,
    onClose
}: {
    person: Person
    onClose: () => void
}) {
    const ids = useId()
    const making = useMutation(makeLoginLink)
    const landings = landingsFor(person)
    const [to, setTo] = useState(landings[0]?.to ?? "/admin")
    const who = person.name ?? person.email
    const failure = making.error === null ? null : failureOf(making.error)

    return (
        <section
            aria-labelledby={`${ids}-title`}
            className="flex w-full flex-col gap-4 rounded-lg border bg-background p-4"
        >
            <div className="flex items-center justify-between gap-3">
                <h3 id={`${ids}-title`} className={sectionHeading}>
                    A login link for {who}
                </h3>
                <button
                    data-track="settings-login-link-close"
                    type="button"
                    className={textButton}
                    onClick={onClose}
                >
                    Close
                </button>
            </div>
            {making.data === undefined ? (
                <>
                    <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                        Text it to them. They open it, press once, and they're
                        logged in, with no email or code. It works once, within
                        a day.
                    </p>
                    <div className="flex flex-wrap items-end gap-3">
                        {landings.length > 1 && (
                            <div className="flex flex-col gap-2">
                                <Label htmlFor={`${ids}-to`}>Opens on</Label>
                                <select
                                    id={`${ids}-to`}
                                    value={to}
                                    onChange={(event) =>
                                        setTo(event.target.value)
                                    }
                                    className="h-10 min-w-48 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none pointer-coarse:text-base focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring dark:bg-input/30"
                                >
                                    {landings.map((landing) => (
                                        <option
                                            key={landing.to}
                                            value={landing.to}
                                        >
                                            {landing.name}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}
                        <Button
                            data-track="settings-login-link-make"
                            className="h-10 px-4"
                            disabled={making.isPending}
                            onClick={() =>
                                making.mutate({ slug: person.slug, to })
                            }
                        >
                            <Link2 aria-hidden />
                            {making.isPending ? "Making it…" : "Make the link"}
                        </Button>
                    </div>
                    {needsEmailLogin(making.error) ? (
                        <EmailLoginNeeded to="make a login link" />
                    ) : (
                        failure !== null && (
                            <div className="flex flex-col gap-1.5">
                                <p
                                    role="alert"
                                    className="text-pretty font-medium text-destructive text-sm"
                                >
                                    {whyNoLink(failure)}
                                </p>
                                <TeamCause cause={failure.cause} />
                            </div>
                        )
                    )}
                </>
            ) : (
                <>
                    <input
                        readOnly
                        aria-label={`Login link for ${who}`}
                        value={making.data.link}
                        onFocus={(event) => event.target.select()}
                        className="h-10 w-full min-w-0 rounded-lg border border-input bg-muted px-2.5 font-mono text-sm outline-none pointer-coarse:text-base focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
                    />
                    <div className="flex flex-wrap items-center gap-3">
                        <CopyPrompt
                            track="settings-login-link-copy"
                            prompt={making.data.link}
                            label="Copy link"
                        />
                        <ShareLink link={making.data.link} who={who} />
                    </div>
                    <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                        It works once, until {moment(making.data.expires_at)}.
                        Whoever opens it is logged in as {who}, so send it only
                        to them. Another link, or a login email to them, ends
                        this one.
                    </p>
                </>
            )}
        </section>
    )
}

// The pages a link can open on: the admin's sections `person` can see, in
// the sidebar's order, the one /admin opens on first
function landingsFor(person: Person) {
    if (person.permissions === null) {
        return []
    }
    return shownTo(ADMIN_NAVIGATION, person.permissions).flatMap(
        ({ sections }) =>
            sections.map((section) => ({
                to: String(section.to),
                name: section.name
            }))
    )
}

// Sharing the link, where the device can, as a phone hands it to Messages
function ShareLink({ link, who }: { link: string; who: string }) {
    if (typeof navigator === "undefined" || !("share" in navigator)) {
        return null
    }
    return (
        <Button
            data-track="settings-login-link-share"
            size="sm"
            variant="outline"
            onClick={() =>
                navigator
                    .share({ title: `Login link for ${who}`, url: link })
                    .catch((error: unknown) => {
                        // Closing the share sheet rejects it too
                        console.info("The link wasn't shared", { error })
                    })
            }
        >
            <Share aria-hidden />
            Share
        </Button>
    )
}

/** What the panel says when no link was made, by the API's reason. */
export function whyNoLink(failure: ApiFailure) {
    switch (failure.reason) {
        case "rate-limited": {
            const seconds = failure.retry_after ?? 3600
            if (seconds <= 60) {
                return "A login went to them less than a minute ago. Try again in a minute."
            } else {
                const minutes = Math.ceil(seconds / 60)
                return `That's a lot of logins for them for now. Try again in ${minutes} minutes.`
            }
        }
        case "not-listed":
            return "They aren't on the team any more."
        case "above-you":
        case "not-permitted":
            return failure.message
        default:
            return "Login links aren't working right now. Try again in a few minutes."
    }
}
