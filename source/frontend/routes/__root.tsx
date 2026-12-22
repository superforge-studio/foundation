import { type QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
    createRootRouteWithContext,
    HeadContent,
    Outlet,
    ScriptOnce,
    Scripts,
    useRouter
} from "@tanstack/react-router"
import { type ReactNode, useEffect } from "react"
import { ConsentBanner } from "@/frontend/components/site/consent-banner"
import { Toolbar } from "@/frontend/components/toolbar/toolbar"
import { watchForNewVersion } from "@/frontend/new-version"
import appCss from "@/frontend/styles.css?url"
import { startVisitors } from "@/frontend/visitors"
import { CLOSE_UNTIL_MARKED } from "@/frontend/visitors/exclude"
import { APPLE_TOUCH_ICON, MANIFEST_PATH } from "@/utilities/manifest"
import { SETTINGS } from "@/utilities/settings"
import { GENERATOR } from "@/utilities/template"

export const Route = createRootRouteWithContext<{
    queryClient: QueryClient
}>()({
    head: () => ({
        meta: [
            { charSet: "utf-8" },
            // The Superforge template this site was built on, in its
            // source only, never on the page. Keep it: it's what Superforge
            // asks in return for the template (utilities/template.ts)
            { name: "generator", content: GENERATOR },
            // `viewport-fit=cover` lets the page reach a phone's edges and
            // gives `env(safe-area-inset-*)` its values, which whatever sits
            // on an edge pads itself by: without it they're 0, and an
            // installed app's tabs sit under the iPhone's home indicator.
            // Safari's own tab keeps the page above its bars, whatever this
            // says (styles.css, "Safe areas")
            {
                name: "viewport",
                content:
                    "width=device-width, initial-scale=1, viewport-fit=cover"
            },
            // The business's name and what it does, for a page that sets
            // neither: the app's settings (utilities/settings/), which
            // the owner's setup sets
            { title: SETTINGS.site_title },
            { name: "description", content: SETTINGS.site_description },
            // Installable (utilities/manifest.ts): what an iPhone's Home
            // Screen reads, which the manifest says to everything else,
            // opening the app full screen under its name
            { name: "mobile-web-app-capable", content: "yes" },
            { name: "apple-mobile-web-app-capable", content: "yes" },
            { name: "apple-mobile-web-app-title", content: SETTINGS.site_title }
        ],
        links: [
            { rel: "stylesheet", href: appCss },
            { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
            { rel: "manifest", href: MANIFEST_PATH },
            { rel: "apple-touch-icon", href: APPLE_TOUCH_ICON }
        ]
    }),
    shellComponent: RootDocument,
    component: Root
})

// Every page's queries share the router's query cache (router.tsx). Every
// page records what its visitors view, click and run into, in the app's own
// database, from an effect, so only ever in the browser, and asks first,
// in the banner, when the server says to (frontend/visitors/). Whoever's logged in gets the toolbar on every page,
// to comment on what they see, wherever Infra keeps what they file
// (components/toolbar/). And every page listens for a newer build than its
// own, which a move to another page then loads (frontend/new-version.ts).
function Root() {
    const { queryClient } = Route.useRouteContext()
    const router = useRouter()
    useEffect(() => startVisitors(router), [router])
    useEffect(
        () => watchForNewVersion(router.history, queryClient),
        [router, queryClient]
    )
    return (
        <QueryClientProvider client={queryClient}>
            <Outlet />
            <ConsentBanner />
            <Toolbar />
        </QueryClientProvider>
    )
}

function RootDocument({ children }: { children: ReactNode }) {
    return (
        <html lang="en">
            <head>
                {/* Before any of the page is drawn */}
                <ScriptOnce>{CLOSE_UNTIL_MARKED}</ScriptOnce>
                <HeadContent />
            </head>
            <body className="min-h-screen antialiased">
                {children}
                <Scripts />
            </body>
        </html>
    )
}
