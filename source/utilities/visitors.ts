// Whom the site remembers between visits: the owner's choice, which
// the owner's setup sets, `visitor_mode` in utilities/settings/app.ts. The
// server applies it to every batch of the pages' events (backend/visits/),
// by each visitor's answer and where they are, and tells the page whether
// to ask (backend/visits/README.md).

/** Each way the site can treat its visitors (`visitor_mode`, utilities/settings/). */
export const VISITOR_MODES = ["remember", "ask-in-eu", "ask", "never"] as const
export type VisitorMode = (typeof VISITOR_MODES)[number]

/**
 * Where an event came from: a page, through /api/visits, or the server
 * itself, which records what only it knows, like a sign-up.
 */
export const EVENT_SOURCES = ["browser", "server"] as const

/**
 * The events the pages' script sends itself (frontend/visitors/), which
 * the app's own events can't be named: a page viewed and left, a click,
 * a burst of clicks in one place (`rage-click`), a click on what looks
 * clickable that did nothing (`dead-click`), and an error.
 */
export const SCRIPT_EVENTS = [
    "view",
    "leave",
    "click",
    "rage-click",
    "dead-click",
    "error"
] as const

/** The kinds of device a visitor's browser says it's on. */
export const DEVICES = ["mobile", "tablet", "desktop"] as const
export type Device = (typeof DEVICES)[number]

/**
 * The credit a screen owes wherever it shows where visitors were, like a
 * map of them or a list of countries: the places come from DB-IP's
 * database (backend/visits/location.ts), which is free under CC BY 4.0 as
 * long as what shows them links back.
 */
export const LOCATION_CREDIT = {
    text: "IP Geolocation by DB-IP",
    url: "https://db-ip.com"
} as const
