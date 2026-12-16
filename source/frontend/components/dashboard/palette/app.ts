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
 *   // Searched on the server as typing pauses, a stable list
 *   const SEARCHES: readonly PaletteSearch[] = [
 *       {
 *           key: "customers",
 *           heading: "Customers",
 *           about: "Customers are found by name, email or phone.",
 *           find: async (query, signal) => {
 *               const response = await client.api.customers.$get(
 *                   { query: { search: query } },
 *                   { init: { signal } }
 *               )
 *               ...
 *           }
 *       }
 *   ]
 *
 * Its groups go before the template's, so what's the app's own comes
 * first while nothing is typed. Nothing, as the template ships.
 */
export function useAppPalette(): AppPalette {
    return NOTHING
}

const NOTHING: AppPalette = { groups: [], searches: [] }
