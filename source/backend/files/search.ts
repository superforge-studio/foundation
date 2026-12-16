import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm"
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core"
import { file_folders, files } from "@/database/schema"
import { FOUNDATION_SEARCH_VECTORS } from "@/database/search"
import { defineSearchKind } from "../search/define"

// Your files and their folders, found by their names, for a role that
// reaches the files, as find.ts finds them: nothing in Trash, or in a
// folder that is, and no file still uploading. No screen of the
// template's shows them, so neither opens anywhere (`path`): a copy with a
// Files screen lists them again with its paths (backend/search/kinds.ts).

/**
 * Whether no folder from `folder_id` up is in Trash: true at the top, for
 * no folder. A folder taken to Trash marks itself alone, so what's in it
 * is out of sight by the folders above it.
 */
function outOfTrash(folder_id: AnyPgColumn): SQL {
    // The folders inside go by names of their own, so `folder_id` is
    // always the row being searched, a folder's own ID among them
    return sql`not exists (
        with recursive above (id, parent_id, trashed_at, depth) as (
            select start.id, start.parent_id, start.trashed_at, 1
            from ${file_folders} as start where start.id = ${folder_id}
            union all
            select folder.id, folder.parent_id, folder.trashed_at, above.depth + 1
            from ${file_folders} as folder join above on folder.id = above.parent_id
            where above.depth < 32
        )
        select 1 from above where above.trashed_at is not null
    )`
}

const parent = alias(file_folders, "parent")

/** A file in Your files, by its name, in the folder it's in. */
export const fileSearch = defineSearchKind({
    kind: "file",
    area: "files",
    from: files,
    id: files.id,
    vector: FOUNDATION_SEARCH_VECTORS.file(files),
    at: files.updated_at,
    about: files.folder_id,
    where: and(
        eq(files.state, "ready"),
        isNull(files.trashed_at),
        outOfTrash(files.folder_id)
    ),
    show: async (database, ids) => {
        const found = await database
            .select({
                id: files.id,
                name: files.name,
                folder_id: parent.id,
                folder_name: parent.name
            })
            .from(files)
            .leftJoin(parent, eq(parent.id, files.folder_id))
            .where(inArray(files.id, ids))
        return found.map((file) => ({
            id: file.id,
            label: "File",
            title: file.name,
            snippet: null,
            path: null,
            about:
                file.folder_id === null || file.folder_name === null
                    ? null
                    : {
                          kind: "folder",
                          id: file.folder_id,
                          title: file.folder_name
                      }
        }))
    }
})

/** A folder in Your files, by its name, in the folder it's in. */
export const folderSearch = defineSearchKind({
    kind: "folder",
    area: "files",
    from: file_folders,
    id: file_folders.id,
    vector: FOUNDATION_SEARCH_VECTORS.folder(file_folders),
    at: file_folders.created_at,
    about: file_folders.parent_id,
    where: outOfTrash(file_folders.id),
    show: async (database, ids) => {
        const found = await database
            .select({
                id: file_folders.id,
                name: file_folders.name,
                parent_id: parent.id,
                parent_name: parent.name
            })
            .from(file_folders)
            .leftJoin(parent, eq(parent.id, file_folders.parent_id))
            .where(inArray(file_folders.id, ids))
        return found.map((folder) => ({
            id: folder.id,
            label: "Folder",
            title: folder.name,
            snippet: null,
            path: null,
            about:
                folder.parent_id === null || folder.parent_name === null
                    ? null
                    : {
                          kind: "folder",
                          id: folder.parent_id,
                          title: folder.parent_name
                      }
        }))
    }
})
