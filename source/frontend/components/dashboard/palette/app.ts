import type { LucideIcon } from "lucide-react"
import type { AppPalette } from "./items"

// This app's own part of the palette, beside the template's (./template.ts),
// so an update from the template never meets it. README.md, beside the
// folder, has how to add to it.

/**
 * This app's own groups and searches. It's called while the palette is
 * open, as a hook, so a group can come from a query, like the customers
 * opened lately, and an item can navigate or run a mutation:
 *
 *   export function useAppPalette(): AppPalette {
 *       const recent = useQuery(recentCustomersQuery)
 *       return {
 *           groups: [
 *               {
 *                   key: "recent",
 *                   heading: "Recent customers",
 *                   untilTyped: true,
 *                   items: (recent.data ?? []).map((customer) => ({
 *                       id: customer.id,
 *                       title: customer.name,
 *                       href: `/admin/customers/${customer.id}`,
 *                       track: "palette-recent-customer"
 *                   }))
 *               }
 *           ],
 *           searches: SEARCHES
 *       }
 *   }
 *
 *   // Searched on the server as typing pauses, a stable list: for what
 *   // isn't a record of the app's, which Results finds once its kind is
 *   // registered (backend/search/), like another service's
 *   const SEARCHES: readonly PaletteSearch[] = [
 *       {
 *           key: "help",
 *           heading: "Help articles",
 *           about: "Help articles are found by their words.",
 *           find: async (query, signal) => {
 *               const response = await client.api.help.$get(
 *                   { query: { search: query } },
 *                   { init: { signal } }
 *               )
 *               ...
 *           }
 *       }
 *   ]
 *
 * Its groups go before the template's, so what's the app's own comes
 * first while nothing is typed, and its searches after the template's
 * Results. Nothing, as the template ships.
 */
export function useAppPalette(): AppPalette {
    return NOTHING
}

const NOTHING: AppPalette = { groups: [], searches: [] }

/**
 * The icon each of this app's own kinds of search result is drawn with in
 * the palette's Results, by the kind it's registered as
 * (backend/search/), over the template's: a kind with none has a
 * magnifying glass.
 *
 *   export const APP_KIND_ICONS = { customer: ContactRound, job: Wrench }
 *
 * None, as the template ships.
 */
export const APP_KIND_ICONS: Readonly<Record<string, LucideIcon>> = {}
