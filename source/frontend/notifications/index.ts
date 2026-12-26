import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import {
    answerInFront,
    keepPushCurrent,
    openedAt,
    pushState,
    sendTestPush,
    serviceWorker,
    turnOffPush,
    turnOnPush
} from "./push"

// Notifications for the team, in the admin: where they stand in this
// browser, turning them on and off and sending a test, for the account
// page's Notifications and the one-time prompt
// (components/dashboard/notifications.tsx), and the admin's side of them,
// mounted once, behind login (routes/admin/route.tsx). README.md here has
// how someone turns them on, an iPhone's Home Screen step among it, and
// backend/push/README.md how the app sends one.

export type { PushState } from "./push"

/**
 * Where notifications stand in this browser, shared by everything that
 * shows it, so turning them on in one shows in all. Read again whenever
 * the page comes back to the front, since the person may have allowed or
 * blocked them in the browser's settings meanwhile.
 */
export const pushStateQuery = queryOptions({
    queryKey: ["push", "state"],
    queryFn: pushState,
    retry: false
})

/**
 * Where notifications stand in this browser, null until it's known, and
 * turning them on and off and sending a test, each from a click.
 */
export function usePush() {
    const query_client = useQueryClient()
    const state = useQuery(pushStateQuery)
    const [busy, setBusy] = useState(false)

    const changed = () =>
        query_client.invalidateQueries({ queryKey: pushStateQuery.queryKey })

    // Asks the browser before anything is awaited, since it asks only
    // during the click
    const turnOn = async () => {
        setBusy(true)
        const turned = await turnOnPush()
        await changed()
        setBusy(false)
        return turned
    }
    const turnOff = async () => {
        setBusy(true)
        await turnOffPush()
        await changed()
        setBusy(false)
    }
    const sendTest = async () => {
        setBusy(true)
        const sent = await sendTestPush()
        if (!sent.ok) {
            await changed()
        }
        setBusy(false)
        return sent
    }
    return {
        state: state.data ?? null,
        busy,
        turnOn,
        turnOff,
        sendTest
    }
}

/**
 * The admin's side of notifications, mounted once, behind login: the
 * service worker registered, this browser's subscription kept in step
 * with who's logged in, a notification clicked while the admin is open
 * taking it where it points, without loading again, and the service
 * worker told that this tab is showing the admin, which it is for as long
 * as this is mounted, whatever address the tab was opened at.
 */
export function useAppNotifications() {
    const router = useRouter()
    const query_client = useQueryClient()

    useEffect(() => {
        if (!("serviceWorker" in navigator)) {
            return
        }
        void serviceWorker()
            .then(() => keepPushCurrent())
            .then(() =>
                query_client.invalidateQueries({
                    queryKey: pushStateQuery.queryKey
                })
            )
        const heard = (event: MessageEvent) => {
            answerInFront(event)
            const href = openedAt(event.data, window.location.origin)
            if (href !== null) {
                void router.navigate({ href })
            }
        }
        navigator.serviceWorker.addEventListener("message", heard)
        return () =>
            navigator.serviceWorker.removeEventListener("message", heard)
    }, [router, query_client])
}
