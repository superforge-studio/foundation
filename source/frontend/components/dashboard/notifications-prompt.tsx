import { useEffect, useState } from "react"
import { Button } from "@/frontend/components/primitives/button"
import { usePush } from "@/frontend/notifications"
import { SETTINGS } from "@/utilities/settings"
import { HomeScreenSteps } from "./notifications"

// Where this device keeps that it's been asked, in localStorage, so it's
// asked once: a browser that won't keep it isn't asked at all
const ASKED = "notifications-asked"

// How long after the admin opens it asks, so it never lands with the page
const ASK_AFTER_MS = 2_000

function asked() {
    try {
        return localStorage.getItem(ASKED) !== null
    } catch (error) {
        console.debug("Whether notifications were asked for wasn't read", {
            error
        })
        return true
    }
}

function rememberAsked() {
    try {
        localStorage.setItem(ASKED, new Date().toISOString())
    } catch (error) {
        console.debug("That notifications were asked for wasn't kept", {
            error
        })
    }
}

/**
 * Asks once on each device, a moment after someone logs in to the admin,
 * whether to turn notifications on, when the app's settings say to
 * (`ask_for_notifications`, utilities/settings/): a small note in a
 * corner rather than a modal, so the admin works the same whether they
 * answer or not, and the account page's Notifications stays for later. On
 * an iPhone in Safari, where they come only from the Home Screen, it says
 * how to add the app there, and asks again once it's opened from it.
 */
export function NotificationsPrompt() {
    const push = usePush()
    // What it's asking, as notifications stood when it did, so it says
    // the same thing while they change under it
    const [shown, setShown] = useState<"off" | "install-first" | null>(null)
    // What turning them on came to, when it wasn't on
    const [trouble, setTrouble] = useState<string | null>(null)
    const asking =
        SETTINGS.ask_for_notifications &&
        (push.state === "off" || push.state === "install-first")
            ? push.state
            : null

    useEffect(() => {
        if (asking === null || asked()) {
            return
        }
        const timer = setTimeout(() => {
            rememberAsked()
            setShown(asking)
        }, ASK_AFTER_MS)
        return () => clearTimeout(timer)
    }, [asking])

    if (shown === null) {
        return null
    }
    const close = () => setShown(null)
    return (
        <section
            aria-labelledby="notifications-prompt-heading"
            className="fixed inset-x-safe-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex flex-col gap-3 rounded-lg border bg-popover p-4 text-popover-foreground shadow-lg md:bottom-safe-4 md:left-auto md:max-w-sm"
        >
            <div className="flex flex-col gap-1">
                {/* layout-exception: a prompt's title over the screen, not a part of it */}
                <h2
                    id="notifications-prompt-heading"
                    className="font-medium text-sm"
                >
                    {shown === "install-first"
                        ? "Get notifications on this iPhone"
                        : "Turn on notifications?"}
                </h2>
                <p className="text-pretty text-muted-foreground text-sm leading-relaxed">
                    {trouble ??
                        `${SETTINGS.site_title} can tell you when something needs you, even when it's closed.`}
                </p>
            </div>
            {shown === "install-first" && <HomeScreenSteps />}
            <div className="flex gap-2">
                {shown === "off" && trouble === null ? (
                    <>
                        <Button
                            data-track="notifications-prompt-turn-on"
                            disabled={push.busy}
                            className="flex-1 sm:flex-none sm:px-4"
                            onClick={async () => {
                                const turned = await push.turnOn()
                                if (turned.ok || turned.error === "declined") {
                                    close()
                                } else if (turned.error === "blocked") {
                                    setTrouble(
                                        "The browser blocked them. You can allow them in its settings, then turn them on from your account."
                                    )
                                } else {
                                    setTrouble(
                                        "They didn't turn on. Try again from your account in a moment."
                                    )
                                }
                            }}
                        >
                            {push.busy ? "Turning on…" : "Turn on"}
                        </Button>
                        <Button
                            data-track="notifications-prompt-not-now"
                            variant="outline"
                            disabled={push.busy}
                            className="flex-1 sm:flex-none sm:px-4"
                            onClick={close}
                        >
                            Not now
                        </Button>
                    </>
                ) : (
                    <Button
                        data-track="notifications-prompt-close"
                        variant="outline"
                        className="flex-1 sm:flex-none sm:px-4"
                        onClick={close}
                    >
                        {trouble === null ? "Got it" : "Close"}
                    </Button>
                )}
            </div>
        </section>
    )
}
