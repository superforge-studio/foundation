import { sql } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { ACCESS } from "@/backend/auth/app"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { file_folders, files, users } from "@/database/schema"
import {
    FOUNDATION_SEARCH_VECTORS,
    searchQuery,
    searchSnippet,
    typedTerms
} from "@/database/search"
import { defineSearchKind } from "../define"
import { matchesOf } from "../find"
import { SEARCH_KINDS } from "../kinds"

// The search (README.md, beside this file): what's typed, read as a search
// box reads it with the last word a prefix, every kind of record found by
// its words for a role that may read it, ranked, paged, refused where it
// should be, and every kind's match through its own index.

type Api = Awaited<ReturnType<typeof testApi>>

// The template's kinds, by name
const SEARCH_KINDS_BY_NAME = Object.fromEntries(
    SEARCH_KINDS.map((kind) => [kind.kind, kind])
) as Record<"team_member" | "file" | "folder", (typeof SEARCH_KINDS)[number]>

// The search as the route answers it, for whoever `cookie` is
async function search(api: Api, cookie: string, query: Record<string, string>) {
    const answered = await api.client.api.search.$get(
        { query: { q: "", ...query } },
        { headers: { cookie } }
    )
    return { status: answered.status, body: await answered.json() }
}

// What a search found, as kind and title, in its order
async function found(api: Api, cookie: string, query: Record<string, string>) {
    const { status, body } = await search(api, cookie, query)
    if (status !== 200 || !("results" in body)) {
        throw new Error(
            `The search answered ${status}: ${JSON.stringify(body)}`
        )
    }
    return body.results.map(({ kind, title }) => `${kind}: ${title}`)
}

// Your files as the tests find them: a folder with a file, one in Trash,
// one inside a folder in Trash, and one still uploading
async function someFiles(api: Api, by: string) {
    const [plans, old] = await api.database
        .insert(file_folders)
        .values([
            { name: "Spring plans", created_by: by },
            { name: "Old stuff", created_by: by, trashed_at: new Date() }
        ])
        .returning({ id: file_folders.id })
    if (plans === undefined || old === undefined) {
        throw new Error("The folders weren't made")
    }
    const [inside] = await api.database
        .insert(file_folders)
        .values({ name: "Invoices kept", parent_id: old.id, created_by: by })
        .returning({ id: file_folders.id })
    if (inside === undefined) {
        throw new Error("The folder wasn't made")
    }
    const file = {
        content_type: "application/pdf",
        size: 1000,
        uploaded_by: by,
        state: "ready" as const
    }
    await api.database.insert(files).values([
        { ...file, name: "Invoice_2026-03 Manning.pdf", folder_id: plans.id },
        { ...file, name: "F-150 wrap quote.pdf" },
        { ...file, name: "The plan.txt" },
        { ...file, name: "Invoice thrown away.pdf", trashed_at: new Date() },
        { ...file, name: "Invoice in an old folder.pdf", folder_id: inside.id },
        { ...file, name: "Invoice half sent.pdf", state: "uploading" }
    ])
    return { plans }
}

describe("what's typed", () => {
    test("the last word is a prefix until a space or a quote ends it", () => {
        expect(typedTerms("maria kev")).toEqual([
            { kind: "word", text: "maria", prefix: false, negated: false },
            { kind: "word", text: "kev", prefix: true, negated: false }
        ])
        expect(typedTerms("maria kevin ")).toEqual([
            { kind: "word", text: "maria", prefix: false, negated: false },
            { kind: "word", text: "kevin", prefix: false, negated: false }
        ])
        expect(typedTerms('"we can do the')).toEqual([
            { kind: "phrase", text: "we can do the", negated: false }
        ])
        expect(typedTerms('wrap -"gloss black" or matte -tint')).toEqual([
            { kind: "word", text: "wrap", prefix: false, negated: false },
            { kind: "phrase", text: "gloss black", negated: true },
            { kind: "or" },
            { kind: "word", text: "matte", prefix: false, negated: false },
            { kind: "word", text: "tint", prefix: false, negated: true }
        ])
    })

    test("phone numbers and codes are read as a record's are", () => {
        expect(typedTerms("call (512) 555-0143 ")).toEqual([
            { kind: "word", text: "call", prefix: false, negated: false },
            { kind: "word", text: "5125550143", prefix: false, negated: false }
        ])
        // Being typed in pieces, a number is its digits
        expect(typedTerms("512-55").at(-1)).toEqual({
            kind: "word",
            text: "51255",
            prefix: true,
            negated: false
        })
        expect(typedTerms("F-150 ABC-1234 3-5")).toEqual([
            { kind: "word", text: "F150", prefix: false, negated: false },
            { kind: "word", text: "ABC1234", prefix: false, negated: false },
            // A range of numbers stays one
            { kind: "word", text: "3-5", prefix: true, negated: false }
        ])
        // An apostrophe ends a word being typed
        expect(
            typedTerms("holden's").map(
                (term) => term.kind === "word" && term.text
            )
        ).toEqual(["holden", "s"])
    })

    test("a number in pieces is its words, or its digits as one", () => {
        const word = (text: string, prefix = false) => ({
            kind: "word",
            text,
            prefix,
            negated: false
        })
        expect(typedTerms("555-0143 ")).toEqual([
            {
                kind: "number",
                digits: "5550143",
                prefix: false,
                words: [word("555-0143")],
                negated: false
            }
        ])
        expect(typedTerms("call 555 01")).toEqual([
            word("call"),
            {
                kind: "number",
                digits: "55501",
                prefix: true,
                words: [word("555"), word("01", true)],
                negated: false
            }
        ])
        // A whole number, a short one and one left out stay words
        expect(typedTerms("5550143 wrap 3-5 -555-0143")).toEqual([
            word("5550143"),
            word("wrap"),
            word("3-5"),
            { ...word("555-0143"), negated: true }
        ])
    })

    test("a query reads each word both ways, and common words alone as names", async () => {
        const api = await testApi()
        const read = async (typed: string) => {
            const answered = await api.database.execute<{ query: string }>(
                sql`select (${searchQuery(typed)})::text as query`
            )
            return answered.rows[0]?.query
        }
        expect(await read("running ")).toBe("'run' | 'running'")
        expect(await read("manni")).toBe("'manni':* | 'manni':*")
        // A common word drops out beside others, and alone is a name
        expect(await read("the wrap ")).toBe("'wrap' | 'wrap'")
        expect(await read("will ")).toBe("'will'")
        expect(await read("-wrap")).toBe("!( 'wrap' | 'wrap' )")
    })

    test("a snippet's only `**` are what matched, never the text's own bold", async () => {
        const api = await testApi()
        const snippet = async (text: string, typed: string) => {
            const answered = await api.database.execute<{ snippet: string }>(
                sql`select ${searchSnippet(sql`${text}::text`, searchQuery(typed))} as snippet`
            )
            return answered.rows[0]?.snippet
        }
        expect(
            await snippet(
                "**Follow up on the chrome delete** for her F150, ***soon***",
                "chrome "
            )
        ).toBe("Follow up on the **chrome** delete for her F150, soon")
        // A lone `*` is left as it is
        expect(
            await snippet("A 5* review of the chrome delete", "chrome ")
        ).toBe("A 5* review of the **chrome** delete")
    })
})

describe("finding", () => {
    test("files and folders by their names, the words of them, and as they're typed", async () => {
        const api = await testApi()
        const ada = await logInAs(api, "ada@example.com")
        const { plans } = await someFiles(api, ada.id)

        expect(await found(api, ada.cookie, { q: "invo" })).toEqual([
            "file: Invoice_2026-03 Manning.pdf"
        ])
        // A name's words aren't cut down to a stem, so it's found as it's
        // typed, and every piece of it is a word
        expect(await found(api, ada.cookie, { q: "manni" })).toEqual([
            "file: Invoice_2026-03 Manning.pdf"
        ])
        expect(await found(api, ada.cookie, { q: "2026 pdf " })).toEqual([
            "file: Invoice_2026-03 Manning.pdf"
        ])
        // A code however it's written
        for (const q of ["f150 ", "F-150 quote", "f-15"]) {
            expect(await found(api, ada.cookie, { q })).toEqual([
                "file: F-150 wrap quote.pdf"
            ])
        }
        // A common word is a name's word too
        expect(await found(api, ada.cookie, { q: "the " })).toEqual([
            "file: The plan.txt"
        ])
        expect(await found(api, ada.cookie, { q: "sprin" })).toEqual([
            "folder: Spring plans"
        ])

        const answered = await search(api, ada.cookie, { q: "manning" })
        expect(answered.status).toBe(200)
        if ("results" in answered.body) {
            // Where it opens is left out: none in the template, and a
            // copy with a Files screen gives its own (../app.ts)
            const results = answered.body.results.map(
                ({ path: _path, ...result }) => result
            )
            expect(results).toEqual([
                {
                    kind: "file",
                    id: expect.any(String),
                    label: "File",
                    title: "Invoice_2026-03 Manning.pdf",
                    snippet: null,
                    at: expect.any(String),
                    about: {
                        kind: "folder",
                        id: plans.id,
                        title: "Spring plans"
                    }
                }
            ])
            expect(answered.body.next_cursor).toBeNull()
        }
    })

    test("nothing in Trash, in a folder that is, or still uploading", async () => {
        const api = await testApi()
        const ada = await logInAs(api, "ada@example.com")
        await someFiles(api, ada.id)
        expect(await found(api, ada.cookie, { q: "invoice " })).toEqual([
            "file: Invoice_2026-03 Manning.pdf"
        ])
        expect(await found(api, ada.cookie, { q: "invoices kept" })).toEqual([])
        expect(await found(api, ada.cookie, { q: "old stuff" })).toEqual([])
    })

    test("someone on the team, by their name or a piece of their address", async () => {
        const api = await testApi()
        const ada = await logInAs(api, "ada@example.com")
        await api.database.insert(users).values([
            {
                slug: "grace",
                email: "grace@harbor.example",
                name: "Grace Manning"
            },
            {
                slug: "linus",
                email: "linus@harbor.example",
                name: "Linus Torvalds",
                deactivated_at: new Date()
            }
        ])
        expect(
            await found(api, ada.cookie, { q: "gra", kinds: "team_member" })
        ).toEqual(["team_member: Grace Manning"])
        expect(
            (
                await found(api, ada.cookie, {
                    q: "harb",
                    kinds: "team_member"
                })
            ).sort()
        ).toEqual(["team_member: Grace Manning", "team_member: Linus Torvalds"])
        const answered = await search(api, ada.cookie, {
            q: "linus@harbor.example "
        })
        if ("results" in answered.body) {
            expect(answered.body.results).toMatchObject([
                {
                    kind: "team_member",
                    label: "Team member, taken off the list",
                    title: "Linus Torvalds",
                    snippet: "linus@harbor.example",
                    path: "/admin/settings?part=team",
                    about: null
                }
            ])
        }
    })

    test("a number however it's typed, as written or as its digits", async () => {
        const api = await testApi()
        const ada = await logInAs(api, "ada@example.com")
        const file = {
            content_type: "text/plain",
            size: 10,
            state: "ready" as const
        }
        await api.database.insert(files).values([
            { ...file, name: "Gate code 5550143.txt" },
            { ...file, name: "Call back 555-0199.txt" }
        ])
        for (const q of ["555-0143 ", "555 0143", "555.01", "(555) 014"]) {
            expect(await found(api, ada.cookie, { q }), q).toEqual([
                "file: Gate code 5550143.txt"
            ])
        }
        for (const q of ["555-0199 ", "555 0199"]) {
            expect(await found(api, ada.cookie, { q }), q).toEqual([
                "file: Call back 555-0199.txt"
            ])
        }
    })

    test("a kind found through another table too, each once, at its best", async () => {
        const api = await testApi()
        const ada = await logInAs(api, "ada@example.com")
        const [spring, receipts] = await api.database
            .insert(file_folders)
            .values([
                { name: "Spring plans", created_by: ada.id },
                { name: "Receipts", created_by: ada.id }
            ])
            .returning({ id: file_folders.id })
        await api.database.insert(files).values(
            [
                { name: "Spring planting.pdf", folder_id: spring?.id },
                { name: "Spring mulch.pdf", folder_id: receipts?.id },
                { name: "Lumber.pdf", folder_id: receipts?.id }
            ].map((file) => ({
                ...file,
                content_type: "application/pdf",
                size: 10,
                state: "ready" as const
            }))
        )
        // A folder found by its own name or a file's in it
        const holding = defineSearchKind({
            ...SEARCH_KINDS_BY_NAME.folder,
            through: [
                {
                    from: files,
                    id: files.folder_id,
                    vector: FOUNDATION_SEARCH_VECTORS.file(files)
                }
            ]
        })
        const matched = async (typed: string) => {
            const answered = await api.database.execute<{ id: string }>(
                sql`select id from ${matchesOf(holding, searchQuery(typed), { words: typed, order: "best", limit: 20 }, 21)} as matched`
            )
            return answered.rows.map((row) => row.id)
        }
        // Spring plans by its name and its file, once, ahead of Receipts,
        // by a file alone
        expect(await matched("spring ")).toEqual([spring?.id, receipts?.id])
        expect(await matched("lumber ")).toEqual([receipts?.id])
        expect(await matched("plans ")).toEqual([spring?.id])

        // And one with nothing else to narrow it, every folder, Trash's too
        const anywhere = defineSearchKind({ ...holding, where: undefined })
        const answered = await api.database.execute<{ id: string }>(
            sql`select id from ${matchesOf(anywhere, searchQuery("lumber "), { words: "lumber ", order: "newest", limit: 20 }, 21)} as matched`
        )
        expect(answered.rows.map((row) => row.id)).toEqual([receipts?.id])

        // Each table through its own index
        await api.database.transaction(async (transaction) => {
            await transaction.execute(sql`set local enable_seqscan = off`)
            await transaction.execute(sql`set local enable_indexscan = off`)
            const plan = await transaction.execute<{ "QUERY PLAN": string }>(
                sql`explain select * from ${matchesOf(holding, searchQuery("spring "), { words: "spring ", order: "best", limit: 20 }, 21)} as matched`
            )
            const lines = plan.rows.map((row) => row["QUERY PLAN"]).join("\n")
            expect(lines).toMatch(
                /Bitmap Index Scan on file_folders_search_index/
            )
            expect(lines).toMatch(/Bitmap Index Scan on files_search_index/)
        })
    })

    test("a phrase finds those words together, and or either", async () => {
        const api = await testApi()
        const ada = await logInAs(api, "ada@example.com")
        await someFiles(api, ada.id)
        expect(await found(api, ada.cookie, { q: '"wrap quote"' })).toEqual([
            "file: F-150 wrap quote.pdf"
        ])
        expect(await found(api, ada.cookie, { q: '"quote wrap"' })).toEqual([])
        expect(
            (await found(api, ada.cookie, { q: "manning or plan " })).sort()
        ).toEqual(["file: Invoice_2026-03 Manning.pdf", "file: The plan.txt"])
        expect(await found(api, ada.cookie, { q: "pdf -wrap " })).toEqual([
            "file: Invoice_2026-03 Manning.pdf"
        ])
    })
})

describe("order, filters and pages", () => {
    test("the best match first, or the newest, a page at a time", async () => {
        const api = await testApi()
        const ada = await logInAs(api, "ada@example.com")
        const day = 24 * 60 * 60 * 1000
        await api.database.insert(files).values(
            Array.from({ length: 25 }, (_, index) => ({
                name:
                    index === 3
                        ? "Report report report.pdf"
                        : `Report ${index} for the season.pdf`,
                content_type: "application/pdf",
                size: 10,
                state: "ready" as const,
                updated_at: new Date(Date.UTC(2026, 0, 1) + index * day)
            }))
        )
        const best = await found(api, ada.cookie, { q: "report ", limit: "10" })
        expect(best[0]).toBe("file: Report report report.pdf")
        expect(best).toHaveLength(10)

        const newest = await search(api, ada.cookie, {
            q: "report ",
            order: "newest",
            limit: "10"
        })
        if (!("results" in newest.body)) {
            throw new Error("The search failed")
        }
        expect(newest.body.results[0]?.title).toBe(
            "Report 24 for the season.pdf"
        )
        expect(newest.body.next_cursor).toBe("10")
        const second = await search(api, ada.cookie, {
            q: "report ",
            order: "newest",
            limit: "10",
            cursor: "20"
        })
        if (!("results" in second.body)) {
            throw new Error("The search failed")
        }
        expect(second.body.results.map(({ title }) => title)).toEqual([
            "Report 4 for the season.pdf",
            "Report report report.pdf",
            "Report 2 for the season.pdf",
            "Report 1 for the season.pdf",
            "Report 0 for the season.pdf"
        ])
        expect(second.body.next_cursor).toBeNull()

        // A window of when it happened, and only what's about one record
        expect(
            await found(api, ada.cookie, {
                q: "report ",
                after: "2026-01-20T00:00:00Z",
                before: "2026-01-22T00:00:00Z"
            })
        ).toEqual([
            "file: Report 20 for the season.pdf",
            "file: Report 19 for the season.pdf"
        ])
        expect(
            await found(api, ada.cookie, {
                q: "report ",
                about: "00000000-0000-4000-8000-000000000000"
            })
        ).toEqual([])
    })

    test("each kind for a role that may read it, and one asked for by name refused", async () => {
        const api = await testApi({
            access: {
                team: [],
                roles: { ...ACCESS.roles, member: { team: "read" } }
            }
        })
        const ada = await logInAs(api, "ada@example.com")
        const grace = await logInAs(api, "grace@example.com", "member")
        await someFiles(api, ada.id)

        expect(await found(api, grace.cookie, { q: "ada" })).toEqual([
            "team_member: Ada Example"
        ])
        expect(await found(api, grace.cookie, { q: "invoice" })).toEqual([])
        const refused = await search(api, grace.cookie, {
            q: "invoice",
            kinds: "file"
        })
        expect(refused.status).toBe(403)
        expect(refused.body).toMatchObject({
            error: { reason: "not-permitted", area: "files", level: "read" }
        })
    })

    test("what it refuses", async () => {
        const api = await testApi()
        const ada = await logInAs(api, "ada@example.com")
        const unknown = await search(api, ada.cookie, {
            q: "a",
            kinds: "planet"
        })
        expect(unknown.status).toBe(400)
        expect(unknown.body).toMatchObject({
            error: { reason: "unknown-kind", kind: "planet" }
        })
        const only_out = await search(api, ada.cookie, { q: "-wrap" })
        expect(only_out.status).toBe(400)
        expect(only_out.body).toMatchObject({
            error: { reason: "nothing-to-find" }
        })
        expect((await search(api, ada.cookie, { q: "   " })).status).toBe(400)
        expect(
            (
                await search(api, ada.cookie, {
                    q: "a",
                    after: "2026-02-01T00:00:00Z",
                    before: "2026-01-01T00:00:00Z"
                })
            ).status
        ).toBe(400)
        const logged_out = await api.client.api.search.$get({
            query: { q: "a" }
        })
        expect(logged_out.status).toBe(401)
    })
})

test("every kind's match goes through its table's search index", async () => {
    const api = await testApi()
    const query = searchQuery("report ")
    await api.database.transaction(async (transaction) => {
        // Only an index could answer, so a plan without one is a vector
        // that isn't its index's
        await transaction.execute(sql`set local enable_seqscan = off`)
        await transaction.execute(sql`set local enable_indexscan = off`)
        for (const kind of SEARCH_KINDS) {
            for (const order of ["best", "newest"] as const) {
                const plan = await transaction.execute<{
                    "QUERY PLAN": string
                }>(
                    sql`explain select * from ${matchesOf(kind, query, { words: "report ", order, limit: 20 }, 21)} as matched`
                )
                const lines = plan.rows
                    .map((row) => row["QUERY PLAN"])
                    .join("\n")
                expect(lines, `${kind.kind}, ${order}`).toMatch(
                    /Bitmap Index Scan on \w+_search_index/
                )
            }
        }
    })
})
