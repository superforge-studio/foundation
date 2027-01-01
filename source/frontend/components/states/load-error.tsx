import { Button } from "@/frontend/components/primitives/button"

/** Reloads the page once online; stays put while offline. */
export function retryPageLoad() {
    if (typeof navigator === "undefined" || navigator.onLine !== false) {
        window.location.reload()
    }
}

/** Shown in a route's place when its code couldn't load (e.g. offline). */
export function LoadError() {
    return (
        <div
            role="alert"
            className="mx-auto flex w-full min-w-0 max-w-3xl flex-1 flex-col items-start gap-6 px-4 py-6 sm:px-8 sm:py-8"
        >
            <div className="flex flex-col gap-1">
                <h1 className="text-balance font-heading font-semibold text-2xl tracking-tight">
                    This page couldn't load
                </h1>
                <p className="text-pretty text-muted-foreground text-sm">
                    Check your connection and try again.
                </p>
            </div>
            <Button
                data-track="page-retry"
                type="button"
                variant="outline"
                onClick={retryPageLoad}
            >
                Retry
            </Button>
        </div>
    )
}
