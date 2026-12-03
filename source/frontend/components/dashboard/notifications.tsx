import { Bell, Share, SquarePlus } from "lucide-react"
import { useState } from "react"
import { Button } from "@/frontend/components/primitives/button"
import { type PushState, usePush } from "@/frontend/notifications"
import { SETTINGS } from "@/utilities/settings"
import { sectionHeading, textButton } from "./shell"

// Notifications on someone's account page: where they stand in this
// browser, turning them on and off, and a test, with what to do on an
// iPhone, which shows them only from the Home Screen, and in a browser
// that blocked them (frontend/notifications/). Each browser and device is
// on or off by itself.

const NAME = SETTINGS.site_title

// What the section says for each state notifications can be in here
const SAYS: Record<PushState, string> = {
    unsupported:
        "This browser can't show notifications from websites. Turn them on in another one, like Chrome, Edge, Firefox or Safari, or on your phone.",
    "install-first": `On an iPhone, notifications come to ${NAME} once it's on your Home Screen. Add it there, open it from there, and turn them on in it.`,
    blocked:
        "This browser is blocking notifications from this site. Allow them in its settings for this site, then come back here and turn them on.",
    off: `Get a notification on this device when something needs you, even with ${NAME} closed.`,
    on: "On in this browser. Each of your devices is on or off by itself, so turn them on wherever you want them."
}

// What came of the last thing they did here, until they do the next
type Outcome =
    | "sent"
    | "test-off"
    | "test-gone"
    | "test-failed"
    | "declined"
    | "blocked"
    | "unavailable"

const OUTCOMES: Record<Outcome, string> = {
    sent: "Sent. It shows in a moment, the way the others will.",
    "test-off":
        "This browser's notifications aren't on for you. Turn them off and on again.",
    "test-gone":
        "This browser's notifications ran out. Turn them on again to get them back.",
    "test-failed":
        "The browser's push service didn't take it. Try again in a moment.",
    declined:
        "Notifications are still off: the browser asks once you turn them on.",
    blocked:
        "The browser blocked them. Allow them in its settings for this site, then turn them on here.",
    unavailable: "They didn't turn on. Try again in a moment."
}

/** Notifications in this browser, on the account page. */
export function Notifications() {
    const { state, busy, turnOn, turnOff, sendTest } = usePush()
    const [outcome, setOutcome] = useState<Outcome | null>(null)

    return (
        <section
            aria-labelledby="notifications-heading"
            className="flex flex-col gap-4"
        >
            <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
                    <h2 id="notifications-heading" className={sectionHeading}>
                        Notifications
                    </h2>
                    {state === "on" && (
                        <button
                            type="button"
                            className={textButton}
                            disabled={busy}
                            onClick={async () => {
                                setOutcome(null)
                                await turnOff()
                            }}
                        >
                            Turn off
                        </button>
                    )}
                </div>
                {state === null ? (
                    <div
                        aria-hidden
                        className="h-5 w-64 animate-pulse rounded bg-muted motion-reduce:animate-none"
                    />
                ) : (
                    <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                        {SAYS[state]}
                    </p>
                )}
            </div>
            {state === "install-first" && <HomeScreenSteps />}
            {state === "off" && (
                <Button
                    variant="outline"
                    disabled={busy}
                    className="h-10 w-fit px-4"
                    onClick={async () => {
                        setOutcome(null)
                        const turned = await turnOn()
                        setOutcome(turned.ok ? null : turned.error)
                    }}
                >
                    <Bell aria-hidden />
                    {busy ? "Turning on…" : "Turn on notifications"}
                </Button>
            )}
            {state === "on" && (
                <Button
                    variant="outline"
                    disabled={busy}
                    className="h-10 w-fit px-4"
                    onClick={async () => {
                        setOutcome(null)
                        const sent = await sendTest()
                        setOutcome(sent.ok ? "sent" : `test-${sent.error}`)
                    }}
                >
                    {busy ? "Sending…" : "Send a test"}
                </Button>
            )}
            {outcome !== null && (
                <p
                    role={outcome === "sent" ? "status" : "alert"}
                    className={
                        outcome === "sent"
                            ? "max-w-prose text-pretty text-muted-foreground text-sm"
                            : "max-w-prose text-pretty text-destructive text-sm"
                    }
                >
                    {OUTCOMES[outcome]}
                </p>
            )}
        </section>
    )
}

/**
 * Adding the app to an iPhone's Home Screen, from Safari, the step before
 * notifications can be turned on there. Another browser on an iPhone has
 * its own share button, to the same end.
 */
export function HomeScreenSteps() {
    return (
        <ol className="flex flex-col gap-2 text-sm">
            <li className="flex items-center gap-3">
                <Share
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground"
                />
                <span>
                    Tap <span className="font-medium">Share</span>, in Safari's
                    toolbar
                </span>
            </li>
            <li className="flex items-center gap-3">
                <SquarePlus
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground"
                />
                <span>
                    Choose{" "}
                    <span className="font-medium">Add to Home Screen</span>
                </span>
            </li>
            <li className="flex items-center gap-3">
                <Bell
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground"
                />
                <span>
                    Open {NAME} from your Home Screen, and turn notifications on
                    here
                </span>
            </li>
        </ol>
    )
}
