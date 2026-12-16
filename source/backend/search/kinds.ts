import { fileSearch, folderSearch } from "../files/search"
import { teamMemberSearch } from "../users/search"
import { APP_SEARCH_KINDS } from "./app"
import type { SearchKind } from "./define"

// The template's, each from its feature's `search.ts`
const TEMPLATE_SEARCH_KINDS: SearchKind[] = [
    teamMemberSearch,
    fileSearch,
    folderSearch
]

/**
 * Every kind of record the search finds: the template's, then this app's
 * own (./app.ts, `APP_SEARCH_KINDS`), one of the same `kind` taking the
 * template's place.
 */
export const SEARCH_KINDS: SearchKind[] = [
    ...TEMPLATE_SEARCH_KINDS.filter(
        (template) =>
            !APP_SEARCH_KINDS.some((own) => own.kind === template.kind)
    ),
    ...APP_SEARCH_KINDS
]
