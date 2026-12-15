import type { AppLiveKind } from "@/backend/live/announce"
import type { LiveReads } from "./queries"

// What each of this app's own kinds of live change reads again
// (backend/live/app.ts lists them), after the template's (./queries.ts).
// The template has none of the app's, so this starts empty and no update
// from it changes this file. Every kind the app lists needs a line here,
// which typecheck holds it to. README.md here has how to add one.

/**
 * What each of this app's kinds reads again: the keys of the queries that
 * show it, like `orders: [ordersQuery.queryKey]`, or a function of the
 * changed thing's ID, like `orders: (id) => id === null ? [["orders"]] :
 * [["orders", id], ["orders", "list"]]`.
 */
export const APP_LIVE_QUERIES: Record<AppLiveKind, LiveReads> = {}
