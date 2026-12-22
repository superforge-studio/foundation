import type { Overview } from "./parts"

// This app's own Overview, the page the admin opens on (../overview.tsx),
// so an update from the template never meets it: what it shows, and in
// what order. README.md, beside the folder, "The Overview", has how a
// number and a part are written, and when the page needs another look.

/**
 * What this app's Overview shows, the business at a glance: a few numbers
 * in a strip across the top, then its parts, each a short list of what one
 * screen has for today, in two columns on a computer, `main` and the
 * narrower `side`, and on a phone in one, `main` first. Each names the
 * area its routes name (utilities/permissions/), so a role that can't read
 * it doesn't see it, the page never asks for it, and the rest closes up:
 *
 *   export const APP_OVERVIEW: Overview = {
 *       numbers: [
 *           { key: "jobs", area: "jobs", Tile: JobsToday },
 *           { key: "quotes", area: "quotes", Tile: QuotesOut }
 *       ],
 *       main: [{ key: "jobs", area: "jobs", Part: TodaysJobs }],
 *       side: [{ key: "quotes", area: "quotes", Part: QuotesToAnswer }]
 *   }
 *
 * Nothing, as the template ships: while it lists nothing, the Overview
 * says how to build the dashboard, which Settings says too
 * (./building.tsx).
 */
export const APP_OVERVIEW: Overview = { numbers: [], main: [], side: [] }
