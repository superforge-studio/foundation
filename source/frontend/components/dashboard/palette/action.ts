import { useEffect, useRef, useState } from "react"
import { FailedRequest } from "@/frontend/queries/failures"
import type { ListedItem } from "./match"

// Running a palette item's `run` action: a synchronous one closes the
// palette at once, while an async one, like logging out, keeps it open
// until it succeeds, and stays open with the failure and Retry when it
// doesn't, so a failed logout never leaves a shared computer logged in
// without saying so.

export type RunnableItem = Extract<ListedItem, { run: () => unknown }>

export type PaletteActionState =
    | { status: "running"; item: RunnableItem; failed: string | null }
    | { status: "failed"; item: RunnableItem; message: string }

/** What to tell a person when a palette action fails. */
export function actionFailureMessage(error: unknown): string {
    if (error instanceof FailedRequest) {
        return error.failure.message
    } else {
        return "The server didn't answer"
    }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
    return (
        typeof value === "object" &&
        value !== null &&
        "then" in value &&
        typeof value.then === "function"
    )
}

/**
 * Runs a palette item's `run` action, keeping the palette open while an
 * async one is in flight and if it fails, and closing it once it succeeds.
 */
export function usePaletteAction(close: () => void) {
    const [action, setAction] = useState<PaletteActionState | null>(null)
    const running = useRef(false)
    const mounted = useRef(true)
    const close_ref = useRef(close)
    close_ref.current = close

    useEffect(() => {
        mounted.current = true
        return () => {
            mounted.current = false
        }
    }, [])

    function run(item: RunnableItem) {
        if (running.current) {
            return
        }
        const failed =
            action?.status === "failed" && action.item.key === item.key
                ? action.message
                : null
        let result: unknown
        try {
            result = item.run()
        } catch (error) {
            console.error("A palette action failed", {
                item: item.track,
                error
            })
            setAction({
                status: "failed",
                item,
                message: actionFailureMessage(error)
            })
            return
        }
        if (isPromiseLike(result)) {
            running.current = true
            setAction({ status: "running", item, failed })
            void Promise.resolve(result).then(
                () => {
                    running.current = false
                    if (mounted.current) {
                        setAction(null)
                        close_ref.current()
                    }
                },
                (error: unknown) => {
                    running.current = false
                    console.error("A palette action failed", {
                        item: item.track,
                        error
                    })
                    if (mounted.current) {
                        setAction({
                            status: "failed",
                            item,
                            message: actionFailureMessage(error)
                        })
                    }
                }
            )
        } else {
            setAction(null)
            close_ref.current()
        }
    }

    return { action, run }
}
