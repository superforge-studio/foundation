import { type SQL, sql } from "drizzle-orm"
import type { AnyPgColumn } from "drizzle-orm/pg-core"

// Everything the app searches by its words, as Postgres's full-text search
// reads it: each searched table's words as one `tsvector`, which a GIN
// index of that table keeps (./schema/), and backend/search/ matches what
// someone types against. The index is on the expression itself, never a
// column of its own: a stored column would rewrite the table, holding its
// reads, as the migration that adds it runs, and Drizzle would read it back
// in every `select()` of the table. So the schema's indexes and the
// search's queries both build their vectors here, from the same functions:
// Postgres uses an index only for the very expression it was built on.
//
// Changing what a vector says changes its index: `pnpm database:generate`
// then writes a migration that builds it again, which holds the table's
// writes while it does (workbench/writing-code.md, "Migrations").
// backend/search/README.md has the model.

/**
 * How a part of a record is read: `words`, what people write, in English,
 * so a word matches its other forms ("wrapped" finds "wrap") and its
 * common words, like "the", are left out; or `names`, a name, an address,
 * a file's name or a title of a few words, each word as it's written, so
 * a name is never cut down to a stem ("Manning" isn't "man") and still
 * matches as it's being typed. A query is read both ways (`searchQuery`).
 */
export type SearchReading = "words" | "names"

const CONFIGS = { words: "english", names: "simple" } as const

/**
 * The most of one part of a record that's searched: the first quarter of
 * a million characters, a long day's transcript, so no vector reaches
 * Postgres's limit for one (a megabyte), which would fail the write.
 */
export const SEARCH_MOST_CHARACTERS = 250_000

/**
 * A phone number, however it's written: `(512) 555-0143`,
 * `512-555-0143`, `512.555.0143`, `512 555 0143`, `5125550143`, with or
 * without `+1` or `1` in front, as its ten digits. A US number, as the
 * businesses the template is for write them; anything else is read as it
 * is. `PHONE_NUMBER_TYPED` is the same, for what someone types.
 */
const PHONE_NUMBER = String.raw`(?<![[:alnum:]])(?:\+?1[-. ]?)?\(?([0-9]{3})\)?[-. ]?([0-9]{3})[-. ]?([0-9]{4})(?![[:alnum:]])`
const PHONE_NUMBER_TYPED =
    /(?<![\p{L}\p{N}])(?:\+?1[-. ]?)?\(?([0-9]{3})\)?[-. ]?([0-9]{3})[-. ]?([0-9]{4})(?![\p{L}\p{N}])/gu

/**
 * A hyphen between a letter and a digit, either way round, as in a model
 * (`F-150`), a plate (`ABC-1234`) or a product code (`2080-G12`), which
 * comes out, so each is one word however it's written (`F150`): Postgres
 * would otherwise read `-150` as a negative number, matching neither. A
 * hyphen between two numbers, like a range (`3-5`), stays.
 * `CODE_HYPHEN_TYPED` is the same, for what someone types.
 */
const CODE_HYPHEN =
    "([[:alpha:]])-(?=[[:digit:]])|([[:digit:]])-(?=[[:alpha:]])"
const CODE_HYPHEN_TYPED = /(\p{L})-(?=[0-9])|([0-9])-(?=\p{L})/gu

// A string as a SQL literal, written into the statement rather than sent
// as a parameter, since an index's expression has none and a query's must
// be the same as its index's to use it
function literal(value: string) {
    return sql.raw(`'${value.replaceAll("'", "''")}'`)
}

/**
 * A record's text as it's searched: at most `SEARCH_MOST_CHARACTERS` of
 * it, each phone number as its ten digits, and each code's hyphen out
 * (above). Its parts go in as literals, so a query built with it is the
 * index's own expression.
 */
export function searchable(text: SQL | AnyPgColumn): SQL {
    const capped = sql`left(${text}, ${sql.raw(String(SEARCH_MOST_CHARACTERS))})`
    const numbers = sql`regexp_replace(${capped}, ${literal(PHONE_NUMBER)}, ${literal(String.raw`\1\2\3`)}, 'g')`
    return sql`regexp_replace(${numbers}, ${literal(CODE_HYPHEN)}, ${literal(String.raw`\1\2`)}, 'g')`
}

/**
 * What someone typed, read as `searchable` reads a record's text, so a
 * phone number or a code they type matches it however it's written.
 */
export function searchableTyped(typed: string) {
    return typed
        .replace(PHONE_NUMBER_TYPED, "$1$2$3")
        .replace(CODE_HYPHEN_TYPED, "$1$2")
}

/**
 * `text` with everything but its letters and digits as spaces, so each
 * piece of an email address (`ada`, `example`, `com`) or a file's name
 * (`invoice`, `march`, `pdf`) is a word of its own, which Postgres would
 * otherwise keep whole. A vector gives it beside the text as it is.
 */
export function inPieces(text: SQL | AnyPgColumn): SQL {
    return sql`regexp_replace(${text}, '[^[:alnum:]]+', ' ', 'g')`
}

/**
 * What a call's or a meeting's transcript said, as one text: each line's
 * words (`content`), never who said them, written out as JSON with its
 * escapes taken out, since only an expression without a subquery can be
 * indexed. Null for none.
 */
export function transcriptText(lines: AnyPgColumn): SQL {
    return sql`regexp_replace(jsonb_path_query_array(${lines}, '$[*].content')::text, ${literal(String.raw`\\(u[0-9a-fA-F]{4}|.)`)}, ' ', 'g')`
}

/** How much a part of a record weighs in its rank: A most, D least. */
export type SearchWeight = "A" | "B" | "C" | "D"

/**
 * A part of a record: its text, which may be null, how it's read (words,
 * unless it says) and its weight (D, the least, unless it says).
 */
export type SearchPart = {
    text: SQL | AnyPgColumn
    reading?: SearchReading
    weight?: SearchWeight
}

/**
 * A record's words as one vector, each part read and weighted as it says,
 * a missing part none: the expression its table's index is built on, and
 * the one a search matches.
 */
export function searchVector(...parts: SearchPart[]): SQL {
    // In parentheses, as an index's expression must be when it isn't a
    // function's call alone
    const joined = sql.join(
        parts.map(({ text, reading = "words", weight = "D" }) => {
            const vector = sql`to_tsvector(${literal(CONFIGS[reading])}, ${searchable(sql`coalesce(${text}, '')`)})`
            return weight === "D"
                ? vector
                : sql`setweight(${vector}, '${sql.raw(weight)}')`
        }),
        sql` || `
    )
    return sql`(${joined})`
}

/**
 * Foundation's searched tables' vectors, from their columns: the schema's
 * index hands each its table's columns as they're declared, and the search
 * the table itself. Someone on the team by their name, weighing most, and
 * their email address, whole and in pieces; a file and a folder by their
 * names, whole and in pieces.
 */
export const FOUNDATION_SEARCH_VECTORS = {
    team_member: (table: { name: AnyPgColumn; email: AnyPgColumn }) =>
        searchVector(
            { text: table.name, reading: "names", weight: "A" },
            { text: table.email, reading: "names", weight: "B" },
            { text: inPieces(table.email), reading: "names", weight: "B" }
        ),
    file: (table: { name: AnyPgColumn }) =>
        searchVector(
            { text: table.name, reading: "names", weight: "A" },
            { text: inPieces(table.name), reading: "names", weight: "A" }
        ),
    folder: (table: { name: AnyPgColumn }) =>
        searchVector(
            { text: table.name, reading: "names", weight: "A" },
            { text: inPieces(table.name), reading: "names", weight: "A" }
        )
}

/**
 * How well a record's vector matches a query, to put the best first:
 * Postgres's cover density (`ts_rank_cd`), so a record with the words
 * close together beats one with them far apart, its parts counting by
 * their weights, divided by its length's logarithm, so a long transcript
 * doesn't win by its length alone.
 */
export function searchRank(vector: SQL, query: SQL): SQL<number> {
    return sql<number>`ts_rank_cd(${vector}, ${query}, 1)`
}

// How a snippet is cut: up to two pieces of text around what matched,
// each 12 to 30 words, with what matched in Markdown's bold
const SNIPPET = `StartSel=**, StopSel=**, MinWords=12, MaxWords=30, MaxFragments=2, FragmentDelimiter=" … "`

// How a text short enough to show whole is shown, with what matched in
// bold: cut into pieces, it would lose the words before its first match
const WHOLE = "StartSel=**, StopSel=**, HighlightAll=true"

// The most characters a text shown whole has, about 30 words
const WHOLE_MOST_CHARACTERS = 200

/**
 * Where `text` matches `query`, as a snippet: a piece or two of it around
 * what matched, or all of it when it's short, with each word that matched
 * in `**`, or its start when none does. It reads `text` as a vector reads
 * a part (`searchable`), in English unless it says, so a phone number in
 * it shows as its ten digits and a code without its hyphen, which is how
 * they matched. Any run of two or more `*` already in the text, like a
 * note's Markdown bold, is taken out first, so the only `**` a snippet has
 * are what matched. Only for the few results a page returns: it reads the
 * whole text again.
 */
export function searchSnippet(
    text: SQL | AnyPgColumn,
    query: SQL,
    reading: SearchReading = "words"
): SQL<string> {
    const read = sql`regexp_replace(${searchable(sql`coalesce(${text}, '')`)}, ${literal(String.raw`\*{2,}`)}, '', 'g')`
    const config = literal(CONFIGS[reading])
    return sql<string>`case when length(${read}) <= ${sql.raw(String(WHOLE_MOST_CHARACTERS))} then ts_headline(${config}, ${read}, ${query}, ${literal(WHOLE)}) else ts_headline(${config}, ${read}, ${query}, ${literal(SNIPPET)}) end`
}

/** A word someone typed, a prefix while it's still being typed. */
export type TypedWord = {
    kind: "word"
    text: string
    prefix: boolean
    negated: boolean
}

/**
 * A piece of what someone typed: a word, `"a phrase"`, either left out
 * (`-word`, `-"a phrase"`), or `or` between two. The last word is a
 * prefix while it's still being typed: when nothing, not even a space,
 * comes after it. Words that are a number in pieces, like a phone number's
 * last seven digits (`555-0143`, `555 0143`) or its start (`(512) 555`),
 * are a `number`: those words, their digits as one, or each group of them,
 * so it's found however a record keeps its digits.
 */
export type TypedTerm =
    | TypedWord
    | { kind: "phrase"; text: string; negated: boolean }
    | {
          kind: "number"
          digits: string
          prefix: boolean
          words: TypedWord[]
          negated: false
      }
    | { kind: "or" }

/**
 * What someone typed, as the terms a query is made of: their text read as
 * a record's is (`searchableTyped`), then cut into words, phrases in
 * quotes, words to leave out and `or`, as a search box reads them
 * (Postgres's `websearch_to_tsquery`), except that the last word, while
 * it's being typed, finds every word it starts ("kev" finds Kevin). A
 * prefix of digits alone, like a phone number being typed in pieces
 * (`512-55`), is its digits.
 */
export function typedTerms(typed: string): TypedTerm[] {
    const text = searchableTyped(typed.trimStart())
    const terms: TypedTerm[] = []
    let at = 0
    while (at < text.length) {
        while (at < text.length && /\s/u.test(text.charAt(at))) {
            at += 1
        }
        if (at >= text.length) {
            break
        }
        let negated = false
        if (
            text.charAt(at) === "-" &&
            at + 1 < text.length &&
            !/\s/u.test(text.charAt(at + 1))
        ) {
            negated = true
            at += 1
        }
        if (text.charAt(at) === '"') {
            const end = text.indexOf('"', at + 1)
            const phrase = text.slice(at + 1, end === -1 ? undefined : end)
            at = end === -1 ? text.length : end + 1
            if (phrase.trim() !== "") {
                terms.push({ kind: "phrase", text: phrase.trim(), negated })
            }
            continue
        }
        let end = at
        while (
            end < text.length &&
            !/\s/u.test(text.charAt(end)) &&
            text.charAt(end) !== '"'
        ) {
            end += 1
        }
        const word = text.slice(at, end)
        at = end
        if (!negated && word.toLowerCase() === "or") {
            terms.push({ kind: "or" })
            continue
        }
        terms.push({ kind: "word", text: word, prefix: false, negated })
    }
    // The last word is a prefix while nothing comes after it
    const last = terms.at(-1)
    if (
        last?.kind === "word" &&
        !last.negated &&
        text === text.trimEnd() &&
        !text.endsWith('"')
    ) {
        const pieces = prefixPieces(last.text)
        terms.pop()
        pieces.forEach((piece, index) => {
            terms.push({
                kind: "word",
                text: piece,
                prefix: index === pieces.length - 1,
                negated: false
            })
        })
    }
    return numbersIn(terms)
}

// A word of digits and what a number's written with between them
const NUMBER_PIECE = /^[0-9().+-]*[0-9][0-9().+-]*$/

// The words that are a number in pieces, each run of them as a `number`:
// two or more such words, or one with more than its digits in it, of four
// digits or more, so `555-0143` and `555 0143` are found as `5550143` too,
// and a range like `3-5` stays as it is
function numbersIn(terms: TypedTerm[]): TypedTerm[] {
    const read: TypedTerm[] = []
    let run: TypedWord[] = []
    const close = () => {
        const digits = run.map((word) => word.text.replace(/\D/g, "")).join("")
        const pieced =
            run.length > 1 || (run[0] !== undefined && /\D/.test(run[0].text))
        if (pieced && digits.length >= 4) {
            read.push({
                kind: "number",
                digits,
                prefix: run.at(-1)?.prefix ?? false,
                words: run,
                negated: false
            })
        } else {
            read.push(...run)
        }
        run = []
    }
    for (const term of terms) {
        if (
            term.kind === "word" &&
            !term.negated &&
            NUMBER_PIECE.test(term.text)
        ) {
            run.push(term)
        } else {
            close()
            read.push(term)
        }
    }
    close()
    return read
}

// The last word, being typed, as the words Postgres reads it as, the last
// of them its prefix: a phone number or a code of digits as its digits,
// and otherwise cut at anything but letters, digits and an address's or a
// file's `@`, `.`, `_` and `-`
function prefixPieces(word: string) {
    if (
        /^[0-9().+-]+$/.test(word) &&
        /[0-9]{3}/.test(word.replace(/\D/g, ""))
    ) {
        return [word.replace(/\D/g, "")]
    }
    return word
        .split(/[^\p{L}\p{N}@._-]+/u)
        .map((piece) => piece.replace(/^[-._@]+|[-._@]+$/g, ""))
        .filter((piece) => piece !== "")
}

// A number's digits as a record keeps them: as one word, or each group of
// them as a word, as a name in pieces has them (`inPieces`), the last a
// prefix while it's being typed
function digitsOf(term: Extract<TypedTerm, { kind: "number" }>) {
    const end = term.prefix ? ":*" : ""
    const groups = term.words
        .flatMap((word) => word.text.match(/[0-9]+/g) ?? [])
        .map((group) => `'${group}'`)
    return sql`(to_tsquery('simple', ${`'${term.digits}'${end}`}) || to_tsquery('simple', ${`${groups.join(" & ")}${end}`}))`
}

// One reading's query for a term, as Postgres's own parsers make it
function termIn(
    term: Exclude<TypedTerm, { kind: "or" }>,
    reading: SearchReading
): SQL {
    const config = literal(CONFIGS[reading])
    if (term.kind === "number") {
        const words = term.words.map((word) => termIn(word, reading))
        return sql`((${sql.join(words, sql` && `)}) || ${digitsOf(term)})`
    } else if (term.kind === "phrase") {
        return sql`phraseto_tsquery(${config}, ${term.text})`
    } else if (term.prefix) {
        // A lexeme in quotes, which nothing in it can break out of, then
        // the prefix's mark
        return sql`to_tsquery(${config}, ${`'${term.text.replaceAll("'", "")}':*`})`
    } else {
        return sql`plainto_tsquery(${config}, ${term.text})`
    }
}

// A term as both readings take it: what it is in English or as it's
// written, so it matches a word in a record's words or a name. A common
// word, which English leaves out, is left out of the query too, so "the
// wrap" finds "wrap"; a query of only common words is read as names alone
// (`searchQuery`), so "will" still finds Will.
function termBoth(term: Exclude<TypedTerm, { kind: "or" }>): SQL {
    if (term.kind === "number") {
        const words = term.words.map(termBoth)
        return sql`((${sql.join(words, sql` && `)}) || ${digitsOf(term)})`
    }
    const english = termIn(term, "words")
    const both = sql`case when numnode(${english}) = 0 then ''::tsquery else (${english} || ${termIn(term, "names")}) end`
    return term.negated ? sql`(!! ${both})` : both
}

// The terms joined as a search box joins them: every one needed, but two
// with `or` between them either
function joined(
    terms: TypedTerm[],
    each: (term: Exclude<TypedTerm, { kind: "or" }>) => SQL
): SQL {
    const groups: SQL[][] = [[]]
    let after_or = false
    for (const term of terms) {
        if (term.kind === "or") {
            after_or = true
            continue
        }
        const group = groups.at(-1) ?? []
        if (after_or && group.length > 0) {
            group.push(each(term))
        } else {
            groups.push([each(term)])
        }
        after_or = false
    }
    const anded = groups
        .filter((group) => group.length > 0)
        .map((group) => sql`(${sql.join(group, sql` || `)})`)
    return anded.length === 0
        ? sql`''::tsquery`
        : sql`(${sql.join(anded, sql` && `)})`
}

/**
 * What someone typed as one `tsquery` (`typedTerms`): each term read both
 * ways a record's parts are, so it matches a word in what was written and
 * a name alike, every term needed but those with `or` between, the last
 * word a prefix while it's being typed, and common words left out, unless
 * that leaves nothing, when every word is read as a name. Its words go in
 * as parameters: a query's side of a match can be anything.
 */
export function searchQuery(typed: string): SQL {
    const terms = typedTerms(typed)
    const both = joined(terms, termBoth)
    const names = joined(terms, (term) => {
        const name = termIn(term, "names")
        return term.negated ? sql`(!! ${name})` : name
    })
    return sql`(case when numnode(${both}) = 0 then ${names} else ${both} end)`
}
