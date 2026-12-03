import { SETTINGS } from "./settings"

// The web app manifest, which makes the app installable: added to a
// phone's Home Screen, or installed from a computer's browser, it opens
// in a window of its own, with the business's name and icon, and, on an
// iPhone, it's the only way it can show notifications
// (frontend/notifications/README.md). The server answers it
// (source/server.ts), from the app's settings, so it's named whatever the
// site is; the root route links it from every page's head
// (frontend/routes/__root.tsx), with Apple's own tags for the Home
// Screen beside it.

/** Where the manifest is, which every page's head links. */
export const MANIFEST_PATH = "/manifest.webmanifest"

/**
 * Its icons, in public/: the business's mark on white, a square 512 and
 * 192 pixels across for the manifest, and 180 for an iPhone's Home Screen
 * (`APPLE_TOUCH_ICON`). The owner's setup makes them from their logo
 * (workbench/setup/4-make-it-theirs.md).
 */
export const APP_ICONS = [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" }
] as const

export const APPLE_TOUCH_ICON = "/apple-touch-icon.png"

// The color behind the icon while the app opens, and of the window's bar
// where the device draws one: the icons' white
const BACKGROUND = "#ffffff"

/**
 * The manifest, named as the app's settings name the site: it opens on
 * the admin, where whoever installed it works, and everything on the site
 * opens in its window.
 */
export function appManifest() {
    return {
        id: "/admin",
        name: SETTINGS.site_title,
        short_name: SETTINGS.site_title,
        description: SETTINGS.site_description,
        start_url: "/admin",
        scope: "/",
        display: "standalone",
        background_color: BACKGROUND,
        theme_color: BACKGROUND,
        icons: APP_ICONS
    }
}
