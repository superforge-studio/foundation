import type { SearchKind } from "./define"

/**
 * This app's own kinds of record the search finds, listed after the
 * template's (./kinds.ts), from each of its features' `search.ts`, so an
 * update from the template never meets them. One of the same `kind` as
 * one of the template's takes its place, so a copy that adds a Files
 * screen can list the template's files again, opening there:
 *
 *   export const APP_SEARCH_KINDS: SearchKind[] = [
 *       customerSearch,
 *       {
 *           ...fileSearch,
 *           show: async (database, ids, query) =>
 *               (await fileSearch.show(database, ids, query)).map((file) => ({
 *                   ...file,
 *                   path: `/admin/files?file=${file.id}`
 *               }))
 *       }
 *   ]
 *
 * Each one's table needs its search index, on the very vector it gives
 * (database/search.ts), or the search reads the whole table: README.md,
 * beside this file, has how to add one.
 */
export const APP_SEARCH_KINDS: SearchKind[] = []
