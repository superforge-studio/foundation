# The search

Everything there is, found by its words, through Postgres's own full-text
search, with no other service and no table of its own: what someone types,
matched against every kind of record their role may read, the best match
first, fast enough to ask as each key is typed. The admin's palette asks it
as someone types, Claude through the app's MCP (`list_routes` lists it), and
a script with a token.

## The model

- **A kind of record** (`define.ts`'s `SearchKind`) is a table the search
  finds rows of, defined beside its feature in a `search.ts`
  (`users/search.ts`, `files/search.ts`) and listed in `kinds.ts`, with this
  app's own in `app.ts`. Each says:
  - `kind`, what a result calls it, in snake_case, and `area`, the area of
    the app whose `read` a role needs to find it (`utilities/permissions/`);
  - `from`, its table, or its table joined to what the rest reads, and `id`;
  - `vector`, its words as one `tsvector`: the very expression its table's
    search index is built on (`database/search.ts`), so the match goes
    through the index;
  - `at`, when it happened, and `about`, the record it belongs to, like a
    message's contact, each null for a kind without one;
  - `where`, which of its rows are searched at all, like nothing in Trash;
  - `through`, other tables its rows are found through, each by its own
    index: a contact through their email addresses, kept in a table of
    their own. A row found more than one way is found once, at its best
    rank;
  - `show`, how the found rows show, asked only for the few a page returns.
- **A vector** is built from a record's parts, each read one of two ways
  (`searchVector`): `words`, what people write, in English, so a word
  matches its other forms ("wrapped" finds "wrap") and common words like
  "the" are left out; or `names`, a name, an address, a file's name, each
  word as it's written, so a name is never cut to a stem ("Manning" isn't
  "man") and is found as it's typed. `inPieces` adds an address's or a
  file's name's every piece as a word (`ada`, `example`, `com`). Each part
  weighs A to D in the rank: a name or a title most, a message's text least.
- **Everything is read alike** (`searchable`, `searchableTyped`), a record's
  text and what's typed: each US phone number as its ten digits, however
  it's written, and each hyphen between a letter and a digit taken out, so
  `F-150` is `F150` and `ABC-1234` is `ABC1234`, at most 250,000
  characters of a part, so no vector reaches Postgres's megabyte limit.

## What's typed

`typedTerms` reads it as a search box does (Postgres's
`websearch_to_tsquery`): every word needed, `"a phrase"` needed whole,
`or` between two taking either, and `-word` or `-"a phrase"` leaving out
what has it. The difference: **the last word is a prefix while it's being
typed**, while nothing, not even a space, comes after it, so `kev` finds
Kevin and `512-55` finds a number starting `51255`. A trailing space, or a
closing quote, finishes it.

Words that are a number in pieces, like a phone number's last seven digits
(`555-0143`, `555 0143`) or its start (`(512) 555`), are found as they're
typed, as their digits as one word (`5550143`), or as each group of them
(`555`, `0143`), so they match however a record keeps them: a contact's
number as its digits, a message's as it was written, a file's name in
pieces. One of fewer than four digits, like a range (`3-5`), stays as it
is.

`searchQuery` makes one `tsquery` of the terms, each read both ways, in
English and as written, so it matches a word in what was written and a name
alike. A common word drops out ("the wrap" finds "wrap"), unless every word
is one, when they're read as names alone, so "will" still finds Will and
"the " a file called "The plan".

A word in English matches its other forms only once it's whole: `wrapp`,
on its way to "wrapping", finds nothing in a message's text, which keeps
"wrap", until the word is finished. Names never have that gap.

## How it's fast

Three queries, whatever it finds (`find.ts`):

1. **What was typed**, as one query, once, which also says whether it only
   leaves things out (`nothing-to-find`) or holds no word at all, which
   finds nothing.
2. **The matches**, one query: each kind's own, through its index, then all
   of them together. Ranking a match reads its words again, which every
   match of a common word, in most of a table, would take far too long for,
   so a kind's matches are cut to its newest 500 (`RANKED_MOST`) and those
   ranked: on 160,000 texts, a two-letter prefix in 130,000 of them takes
   about 25 ms this way, and 700 ms ranking all of them. Each kind keeps as
   many as the page needs, and the kinds are ranked together, by Postgres's
   cover density (`ts_rank_cd`) divided by the length's logarithm, so a
   name's match, which weighs most, comes before a word in a long message.
3. **How the page's few show**, a query for each kind among them, with
   their snippets (`searchSnippet`, `ts_headline`), which read the whole
   text again, made for those few alone, with the text's own runs of `*`
   taken out first, so the only `**` in one are what matched.

Every kind's match goes through its own index, which the tests check
(`tests/search.test.ts`): a vector that isn't its index's very expression
reads the whole table.

## The route

`GET /api/search`, for anyone on the team (`loggedIn`), each kind found
only for a role that may read its area. A kind asked for by name that they
may not read is refused as `permitted` refuses (403 `not-permitted`, with
the area and `read`).

| Takes    |                                                                        |
| -------- | ---------------------------------------------------------------------- |
| `q`      | What was typed, 1 to 200 characters, never trimmed (above)             |
| `kinds`  | A comma-separated list of kinds; every one they may read when left out |
| `about`  | Only what's about one record, by its ID, like one contact's            |
| `after`  | Only what happened at or after, an ISO time with its offset            |
| `before` | Only what happened before                                              |
| `order`  | `best`, as it ships, or `newest`                                       |
| `limit`  | How many on a page, 20 unless it says, at most 50                      |
| `cursor` | Where a page starts, as the last page's `next_cursor` gave it          |

It answers `{ results, next_cursor }`, `next_cursor` null at the last page
or the thousandth result, each result:

```ts
{
    kind: "file",
    id: "…",
    label: "File",              // what it is, in words, row by row
    title: "Spring plans.pdf",  // a name, or a message's contact's
    snippet: null,              // the words around what matched, each in **
    at: "2026-12-01T18:22:00.000Z", // or null
    path: null,                 // where it opens in the admin, or null
    about: { kind: "folder", id: "…", title: "Plans" } // or null
}
```

Failures: 400 `invalid` for input that doesn't fit, 400 `unknown-kind`,
400 `nothing-to-find` for only words to leave out (`-wrap`), 401, and 403.

The rank itself is never answered, so a different ranking can come behind
the same answer one day.

## The template's kinds

| Kind          | Area    | Found by                            | At               | About              |
| ------------- | ------- | ----------------------------------- | ---------------- | ------------------ |
| `team_member` | `team`  | Their name and email address        | None             | None               |
| `file`        | `files` | Its name, out of Trash and uploaded | Its last change  | Its folder         |
| `folder`      | `files` | Its name, out of Trash              | When it was made | The folder it's in |

Someone taken off the list is found, and says so. No screen of the
template's shows Your files, so a file's or a folder's `path` is null: a
copy with a Files screen lists them again in `app.ts` with its paths.

## Adding a kind

1. **Its vector**, beside its table: a function from its columns, with
   `searchVector`, each part `words` or `names` and weighed, like
   `FOUNDATION_SEARCH_VECTORS` in `database/search.ts`.
2. **Its index**, in the table's declaration: `index("<table>_search_index")
   .using("gin", vector(table))`. Then `pnpm database:generate`, and above
   its `CREATE INDEX` say how many rows the table holds and so how long the
   index holds its writes, with `-- squawk-ignore
   require-concurrent-index-creation`, as `0005_search.sql` does.
3. **Its kind**, in its feature's `search.ts`, with `defineSearchKind`, the
   same vector over the table itself, and listed in `app.ts`. A kind found
   through another table too gives it in `through`, with that table's own
   vector and index.
4. **A test** that it's found, and the index test passes for it as it is.

## Files

- `define.ts`: `SearchKind`, `SearchShown` and `defineSearchKind`.
- `kinds.ts`: `SEARCH_KINDS`, the template's then `app.ts`'s.
- `app.ts`: `APP_SEARCH_KINDS`, this app's own.
- `find.ts`: `searchFor`, the search, and `matchesOf`, a kind's matches.
- `routes.ts`: `GET /api/search`.
- `database/search.ts`: the vectors, the query, the rank and the snippet.
- `utilities/schemas/search.ts`: what the route takes.
- `tests/search.test.ts`: what's typed, each kind found, Trash, phrases,
  order, windows and pages, who may find what, the refusals, and every
  kind's match through its index.
