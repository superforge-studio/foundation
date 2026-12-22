import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import type { ReactNode } from "react"
import { useSession } from "@/frontend/queries/auth"
import { EmptyCard, Parts, Screen, ScreenHeader } from "./layout"
import { useNow } from "./marks"
import { APP_OVERVIEW } from "./overview/app"
import { BuildYourDashboard } from "./overview/building"
import {
    isEmpty,
    NumberStrip,
    type OverviewPart,
    overviewFor
} from "./overview/parts"
import { settingsShownTo } from "./settings/screen"

// The admin's Overview, where /admin opens: the business at a glance, for
// everyone on the team. What it shows is this app's own to list
// (./overview/app.ts): a few numbers across the top, then its parts, each
// a glimpse of a screen. Until it lists anything, it says how to build the
// dashboard (./overview/building.tsx).

/** The Overview: this app's own, or how to build it while there's none. */
export function OverviewScreen() {
    const session = useSession()
    if (session.status !== "logged-in") {
        // routes/admin/route.tsx draws the way in until someone is
        return null
    } else if (isEmpty(APP_OVERVIEW)) {
        return (
            <FirstOverview
                settings={settingsShownTo(session.permissions).length > 0}
            />
        )
    } else {
        return <Glance {...overviewFor(APP_OVERVIEW, session.permissions)} />
    }
}

// The business at a glance, of what someone's role may read
function Glance(overview: ReturnType<typeof overviewFor>) {
    const { numbers, main, side } = overview
    const now = useNow()
    return (
        <Screen width="wide">
            <ScreenHeader
                title="Overview"
                description={now.toLocaleDateString("en-US", {
                    weekday: "long",
                    month: "long",
                    day: "numeric"
                })}
            />
            {isEmpty(overview) && (
                <EmptyCard>
                    Your role doesn't open anything this page shows. What you
                    can open is in the menu.
                </EmptyCard>
            )}
            {numbers.length > 0 && <NumberStrip numbers={numbers} />}
            {main.length > 0 && side.length > 0 ? (
                <Columns>
                    <Column parts={main} />
                    <Column parts={side} />
                </Columns>
            ) : (
                // A column no one's role fills leaves the other the page
                <Column parts={[...main, ...side]} />
            )}
        </Screen>
    )
}

// Side by side once the screen has the room, and otherwise one under the
// other, as they're read
function Columns({ children }: { children: ReactNode }) {
    return (
        <div
            className={cn(
                "flex min-w-0 flex-col gap-10",
                "@min-[52rem]:grid @min-[52rem]:grid-cols-[minmax(0,1fr)_20rem] @5xl:grid-cols-[minmax(0,1fr)_22rem]"
            )}
        >
            {children}
        </div>
    )
}

function Column({ parts }: { parts: readonly OverviewPart[] }) {
    if (parts.length === 0) {
        return null
    }
    return (
        <Parts>
            {parts.map(({ key, Part }) => (
                <Part key={key} />
            ))}
        </Parts>
    )
}

// Before the business has made it its own: what the dashboard is, and how
// it grows
function FirstOverview({ settings }: { settings: boolean }) {
    return (
        <Screen>
            <ScreenHeader
                title="Overview"
                description="Your business's own dashboard, for the team listed in the app's code. It comes with the team and your account, and the rest is yours to build."
            />

            <BuildYourDashboard />

            <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                {settings && (
                    <>
                        The team is in{" "}
                        <Link
                            data-track="overview-settings"
                            to="/admin/settings"
                            className="text-foreground underline decoration-foreground/40 underline-offset-4 hover:decoration-foreground"
                        >
                            Settings
                        </Link>
                        , the gear beside your name.{" "}
                    </>
                )}
                Your name opens{" "}
                <Link
                    data-track="overview-account"
                    to="/admin/account"
                    className="text-foreground underline decoration-foreground/40 underline-offset-4 hover:decoration-foreground"
                >
                    your account
                </Link>
                : the browsers you're logged in on, the apps you've let in to
                work here as you, and your API tokens.
            </p>
        </Screen>
    )
}
