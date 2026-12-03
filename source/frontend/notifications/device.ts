// What the device is, as far as notifications need it: an iPhone shows a
// site's notifications only once it's on the Home Screen, opened from
// there. Browser-only: called from a click or an effect, never in the
// prerender.

/** An iPhone or iPad, where Safari adds a site to the Home Screen. */
export function isIOS() {
    return (
        /iPhone|iPad|iPod/.test(navigator.userAgent) ||
        // An iPad's Safari says it's a Mac; only the iPad has a touch screen
        (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
    )
}

/**
 * Opened as an installed app, from a Home Screen or as an app on a
 * computer, rather than in a browser's tab.
 */
export function isInstalledApp() {
    return (
        window.matchMedia("(display-mode: standalone)").matches ||
        // Safari's own flag, from before it knew display-mode
        ("standalone" in navigator && navigator.standalone === true)
    )
}
