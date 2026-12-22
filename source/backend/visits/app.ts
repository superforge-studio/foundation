import type { SQL } from "drizzle-orm"
import type { PgColumn } from "drizzle-orm/pg-core"

// This app's own events that a page sends by itself, as it loads or
// draws, with nobody doing anything, like a form's `form-loaded`: they say
// nothing of whether a person was there, so a robot that sends them still
// reads as one (robots.ts). Every other event of the app's own (`track()`)
// is something a person did, like `form-started`, and makes a visit a
// person's. None, as the template ships.
export const APP_UNPROMPTED_EVENTS: string[] = []

// This app's own events that only close something opened before them, as
// `leave` closes a page, like a form's `form-left`, sent as the page hides:
// one that comes long after anything else joins the visit that viewed its
// page, and never starts one (late.ts). None, as the template ships.
export const APP_CLOSING_EVENTS: string[] = []

// This app's own columns that hold a visit's ID (`analytics_visits.id`)
// with no foreign key to it, like a table of where customers came from:
// the `repair-late-visits` job (jobs.ts) never deletes a visit one of them
// names. None, as the template ships.
export const APP_VISIT_REFERENCES: PgColumn[] = []

// This app's own events that only bring a visitor to the site, like a short
// link's opening, which a script does as readily as a person, whether a
// page or the server says so: one doesn't
// keep a visit on a robot's screen, or one nobody saw, from being marked a
// robot's (robots.ts), as every other event of the app's own a person does
// would. None, as the template ships.
export const APP_ARRIVAL_EVENTS: string[] = []

// What else this app knows that makes a visit a real person's, as SQL over
// `analytics_visits`, like one of a customer's: a visit any of these holds
// for is never marked a robot's for its screen, nor as one nobody saw
// (robots.ts). Whatever makes one true later calls `judgeVisitsAgain`
// (summarize.ts). Ask only what's
// set as a visit starts, like its `visitor_id`, or a table of the app's own:
// what's worked out from its events, like `utm_source`, still has its last
// value as the visit is judged. None, as the template ships.
export const APP_KNOWN_VISITS: SQL[] = []
