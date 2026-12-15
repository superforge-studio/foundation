import { CircleFadingArrowUp } from "lucide-react"
import { Button } from "@/frontend/components/primitives/button"
import { loadNewVersion, useNewVersion } from "@/frontend/new-version"

/**
 * Across the top of the admin's screen, once a newer build of the app than
 * this page's is out (frontend/new-version.ts): that it is, and Reload,
 * which loads it. On a computer it's as tall as the sidebar's head, so the
 * two line up as one bar. Until someone reloads, moving to another screen loads
 * it anyway. Its live region is there from the start, empty, so a screen
 * reader says the line as it appears.
 */
export function NewVersion() {
    const out = useNewVersion()
    return (
        <div role="status" className="contents">
            {out && (
                <div className="flex shrink-0 items-center gap-3 border-b bg-muted px-4 py-2 text-sm md:h-14 md:px-6 md:py-0">
                    <CircleFadingArrowUp
                        aria-hidden
                        className="size-4 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1 text-pretty">
                        A new version of the app is out.
                    </span>
                    <Button
                        data-track="new-version-reload"
                        variant="outline"
                        size="sm"
                        onClick={loadNewVersion}
                    >
                        Reload
                    </Button>
                </div>
            )}
        </div>
    )
}
