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
