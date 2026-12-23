// The template's tables: the ones Foundation ships, which an update from
// the template changes. This app's own go in ./app.ts, beside this file,
// which no update touches; `../schema.ts` has the conventions every table
// follows, and exports the two together. A table of the business's own
// starts like `users`, below.
import { sql } from "drizzle-orm"
import {
    type AnyPgColumn,
    bigint,
    boolean,
    check,
    index,
    inet,
    integer,
    jsonb,
    pgTable,
    primaryKey,
    text,
    uniqueIndex,
    uuid
} from "drizzle-orm/pg-core"
// Relative, since drizzle-kit reads this file without the app's `@/` paths
import { API_TOKEN_SCOPES } from "../../utilities/schemas/api-tokens"
import { FILE_STATES } from "../../utilities/schemas/files"
import {
    JOB_ASKED_WITH,
    JOB_REQUEST_STATES
} from "../../utilities/schemas/jobs"
import { USER_SLUG_PATTERN } from "../../utilities/schemas/users"
import { SETTING_CHANGE_THROUGH } from "../../utilities/settings/live"
import { DEVICES, EVENT_SOURCES } from "../../utilities/visitors"
import { WEBHOOK_OUTCOMES } from "../../utilities/webhooks"
import { id, oneOf, timestamp } from "../columns"
import { FOUNDATION_SEARCH_VECTORS } from "../search"
import { auth, internal } from "./namespaces"

// The Postgres schemas beside `public`, from a file of their own, so
// ./app.ts can use them whichever of the two files loads first
export { auth, internal }

// The team, the business's own people, as backend/auth/app.ts lists
// them: the only people who log in. The server's start makes a row for
// everyone listed, and deactivates anyone taken off the list, keeping
// their row so what they did still points at them (backend/users/sync.ts).
// Infra proves an address is theirs at login, and keeps nothing of them.
export const users = pgTable(
    "users",
    {
        id: id(),
        // Who they are to the code, as auth/app.ts lists them: lowercase words
        // joined by hyphens (`ada`, `nick-r`), which never changes, and is
        // never anyone else's, so a row follows its person through a new
        // address, and a slug listed again brings its row back
        slug: text().notNull().unique(),
        // The address they log in with, as the list has it now: trimmed and
        // lowercased, so the index below catches case variants, and the
        // check below refuses one that isn't lowercase. A deactivated row
        // keeps the one it had, which someone listed later may take
        email: text().notNull(),
        // Their first and last name, as the list has them
        name: text(),
        // When they were taken off the list, or null while they're on it.
        // Their sessions end with it, and no login is theirs again until
        // they're listed again.
        deactivated_at: timestamp(),
        // When they last logged in, or null for someone who never has, like
        // someone listed who hasn't yet
        logged_in_at: timestamp(),
        created_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        check(
            "users_slug_check",
            sql.raw(`"${table.slug.name}" ~ '${USER_SLUG_PATTERN.source}'`)
        ),
        // Lowercase, as addressOf makes it (backend/auth/access.ts), so no
        // write can slip a case variant past the index below
        check("users_email_check", sql`${table.email} = lower(${table.email})`),
        // An address is one active person's at a time
        uniqueIndex("users_email_index")
            .on(table.email)
            .where(sql`${table.deactivated_at} is null`),
        // Their name and address's words, which the search finds them by
        // (database/search.ts, backend/search/)
        index("users_search_index").using(
            "gin",
            FOUNDATION_SEARCH_VECTORS.team_member(table)
        )
    ]
)

// A browser's login, which its `session` cookie holds the token for
// (backend/auth/sessions.ts). Only the token's SHA-256 is kept. It lasts 30
// days from when it was last renewed, and logging out deletes it.
export const sessions = auth.table(
    "sessions",
    {
        token_hash: text().primaryKey(),
        user_id: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        // The browser it's in, as it said (its User-Agent), so the account
        // page can say where someone is logged in
        user_agent: text(),
        // For a session a login link Claude or an API token made started:
        // that token's or Claude's connection's ID, and whose it is. Ending
        // either, or taking its person off the team, ends the session; and
        // until its person logs in with their email, it can't make a login
        // link, an API token or let Claude in (backend/auth/README.md, "A
        // login link from Claude or a token"). Null for one they started
        // themselves, or from a link someone made in a browser.
        made_through: uuid(),
        made_by: uuid().references(() => users.id, { onDelete: "cascade" }),
        expires_at: timestamp().notNull(),
        created_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        index("sessions_user_id_index").on(table.user_id),
        index("sessions_made_through_index")
            .on(table.made_through)
            .where(sql`${table.made_through} is not null`),
        index("sessions_made_by_index")
            .on(table.made_by)
            .where(sql`${table.made_by} is not null`),
        check(
            "sessions_made_check",
            sql`(${table.made_through} is null) = (${table.made_by} is null)`
        )
    ]
)

// A login link Claude or an API token made, until it's used or runs out
// (backend/auth/login-links.ts): only its token's SHA-256, what it was made
// through and whose that is, so the session it starts is that one's too
// (`sessions.made_through`). Ending what made it, or taking its person off
// the team, cancels it, so it logs no one in. A link someone made in a
// browser, or the one a login email holds, has no row.
export const login_links = auth.table(
    "login_links",
    {
        token_hash: text().primaryKey(),
        made_through: uuid().notNull(),
        made_by: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        // When Infra stops taking it, after which it's deleted
        expires_at: timestamp().notNull(),
        // When what made it was ended, if it was before the link was used
        cancelled_at: timestamp(),
        created_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        index("login_links_made_through_index").on(table.made_through),
        index("login_links_made_by_index").on(table.made_by),
        index("login_links_expires_at_index").on(table.expires_at)
    ]
)

// A token one of the business's own people made on their account page, for
// what can't log in through a browser, like a script, a scheduled job or
// another platform's agent: it calls the API as them, with what they let it
// do, until they revoke it, which deletes the row, or it runs out
// (backend/auth/api-tokens.ts). Only the token's SHA-256 is kept.
export const api_tokens = auth.table(
    "api_tokens",
    {
        id: id(),
        user_id: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        // What they called it, so they know which script holds it
        name: text().notNull(),
        token_hash: text().notNull().unique(),
        // The token's last characters, shown beside its name, so a token in
        // a script can be matched to its row
        preview: text().notNull(),
        // What it may do (`API_TOKEN_SCOPES`, utilities/schemas/api-tokens.ts),
        // as Claude's tokens may: `read`, the API's `GET` routes, and `act`,
        // everything else its person could do themselves
        scopes: text({ enum: API_TOKEN_SCOPES }).array().notNull(),
        // When it runs out, or null for a token that lasts until it's revoked
        expires_at: timestamp(),
        // When a request last came with it, to within a minute, or null for
        // one never used
        last_used_at: timestamp(),
        created_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        index("api_tokens_user_id_index").on(table.user_id),
        check(
            "api_tokens_scopes_check",
            sql.raw(
                `"${table.scopes.name}" <@ array[${API_TOKEN_SCOPES.map((scope) => `'${scope}'`).join(", ")}]::text[] and cardinality("${table.scopes.name}") > 0`
            )
        )
    ]
)

// The team's own folders, in Your files (backend/files/): each in another,
// or at the top. Only the names and the tree are here; the files' bytes are
// in the Storage bucket, under `files/<file id>` (database/storage/files.ts),
// so a rename or a move changes a row and nothing in the bucket.
export const file_folders = pgTable(
    "file_folders",
    {
        id: id(),
        // The folder it's in, or null at the top
        parent_id: uuid().references((): AnyPgColumn => file_folders.id, {
            onDelete: "cascade"
        }),
        name: text().notNull(),
        // Who made it, or null once they've been removed
        created_by: uuid().references(() => users.id, {
            onDelete: "set null"
        }),
        created_at: timestamp().notNull().defaultNow(),
        // When it went to Trash, with everything in it, or null while it's
        // in use. What's been in Trash for 30 days is deleted for good
        trashed_at: timestamp()
    },
    (table) => [
        index("file_folders_parent_id_index").on(table.parent_id),
        index("file_folders_created_by_index").on(table.created_by),
        index("file_folders_trashed_at_index").on(table.trashed_at),
        // Its name's words, which the search finds it by
        index("file_folders_search_index").using(
            "gin",
            FOUNDATION_SEARCH_VECTORS.folder(table)
        )
    ]
)

// The team's own files, each in a folder or at the top of Your files: its
// name and type as it was uploaded, its size, and whether its bytes have
// reached the bucket yet (`uploading`, then `ready`). The bytes are under
// `files/<id>`, never the name, so the name can change freely.
export const files = pgTable(
    "files",
    {
        id: id(),
        // Restricted, so a folder's row can't go while a file's row is in
        // it: the file's bytes would stay in the bucket with nothing
        // pointing at them. Trash deletes the files first (backend/files/).
        folder_id: uuid().references(() => file_folders.id, {
            onDelete: "restrict"
        }),
        name: text().notNull(),
        content_type: text().notNull(),
        // In bytes: what was declared until it's `ready`, then what the
        // bucket has. A file is at most 100 MB as the template ships
        // (`largest_file`, utilities/settings/), and a bigint, so a copy can
        // raise that past 2 GB
        size: bigint({ mode: "number" }).notNull(),
        // Text with a check, as `users.slug` has one
        state: text({ enum: FILE_STATES }).notNull().default("uploading"),
        uploaded_by: uuid().references(() => users.id, {
            onDelete: "set null"
        }),
        created_at: timestamp().notNull().defaultNow(),
        // When its name, folder or bytes last changed
        updated_at: timestamp().notNull().defaultNow(),
        // As a folder's: in Trash since then, or null
        trashed_at: timestamp()
    },
    (table) => [
        index("files_folder_id_index").on(table.folder_id),
        index("files_uploaded_by_index").on(table.uploaded_by),
        index("files_trashed_at_index").on(table.trashed_at),
        oneOf("files_state_check", table.state, FILE_STATES),
        // Its name's words, which the search finds it by
        index("files_search_index").using(
            "gin",
            FOUNDATION_SEARCH_VECTORS.file(table)
        )
    ]
)

// A visit to the site, a row each: one visitor's page events until 30
// minutes pass without one (backend/visits/, whose README has the rules).
// What the site's own analytics reads: who came, from where, to which page,
// on what, and whether they stayed. Everything from `started_at` to
// `ad_network` is worked out from the visit's events
// (backend/visits/summarize.ts) each time more of them arrive, so a visit
// outlives its events, which are deleted sooner (backend/visits/prune.ts).
// A remembered visitor's IP address is kept on their visit for as long as
// its events are, and nobody else's ever is.
export const analytics_visits = pgTable(
    "analytics_visits",
    {
        id: id(),
        // Who the visitor was: the lasting ID in their `visitor` cookie,
        // when the site remembers them, or else a hash for the day
        // (`anonymous`)
        visitor_id: text().notNull(),
        // Whether `visitor_id` is the day's hash, of their network, their
        // User-Agent and a salt replaced each day (backend/visits/
        // visitors.ts): a visitor the site doesn't remember, who can't be
        // told from anyone once the day is over
        anonymous: boolean().notNull(),
        // Whoever was logged in, only of a visitor the site remembers: the
        // day's hash is never kept beside who someone is
        user_id: uuid().references(() => users.id, { onDelete: "set null" }),
        // One of the team's browsers, one they've logged in on, whether
        // they're logged in for it or not, and whether or not the site
        // remembers the visitor: the business's own people, kept apart
        // from its visitors. It says only that, never who, so it's kept
        // beside the day's hash too (backend/visits/README.md)
        team: boolean().notNull().default(false),
        // Its first event and its last, by the server's clock
        started_at: timestamp().notNull(),
        ended_at: timestamp().notNull(),
        // How many pages it viewed, and links and buttons it clicked
        views: integer().notNull().default(0),
        clicks: integer().notNull().default(0),
        // One page viewed at most, and nothing clicked
        bounced: boolean().notNull().default(true),
        // A robot's, by what it did: under a second, with nothing a person
        // does, or, with no sign of a real person, by a screen only a robot
        // has or by pages all left without ever being on screen, which every
        // report leaves out (`where not robot`). A visit still open on its
        // first page reads true until its `leave` comes
        // (backend/visits/robots.ts)
        robot: boolean().notNull().default(false),
        // The first page it viewed and the last, without query or fragment
        landing_path: text(),
        exit_path: text(),
        // Where it came from, as its landing said: the other site's
        // hostname, the campaign in the address, and the network whose
        // click ID the address carried (`google`, `meta`, `microsoft`,
        // `tiktok` or `linkedin`). Each but `meta` says whose ad was
        // clicked, since only an ad's click carries their IDs. Meta's
        // (`fbclid`) rides on every tap out of Facebook and Instagram, a
        // post's as much as an ad's, so `meta` says only that the visit
        // came from one of them
        referrer: text(),
        utm_source: text(),
        utm_medium: text(),
        utm_campaign: text(),
        utm_term: text(),
        utm_content: text(),
        ad_network: text(),
        // The visitor's IP address as the visit started, only of a visitor
        // the site remembers: the day's hash is never kept beside an
        // address, which would undo it. Blanked once the visit is
        // `KEEP_IP_ADDRESSES_FOR` old (backend/visits/prune.ts)
        ip_address: inet(),
        // Where the visitor was, from their IP address, when the server
        // could tell (backend/visits/location.ts): an ISO 3166-1 country
        // code, like `US`, and, only with the city database, its region's
        // and city's names
        country: text(),
        region: text(),
        city: text(),
        // What they were on, from their browser's User-Agent, which isn't
        // kept (backend/visits/browsers.ts)
        device: text({ enum: DEVICES }),
        browser: text(),
        os: text()
    },
    (table) => [
        // A report's window, and the visits old enough to delete
        index("analytics_visits_started_at_index").on(table.started_at),
        // A visitor's latest visit, which their next event joins or follows
        index("analytics_visits_visitor_id_ended_at_index").on(
            table.visitor_id,
            table.ended_at
        ),
        // The addresses old enough to blank, and only those: the rest of
        // the visits have none
        index("analytics_visits_ip_address_started_at_index")
            .on(table.started_at)
            .where(sql`${table.ip_address} is not null`),
        // Whose visits to unlink when a user is removed
        index("analytics_visits_user_id_index")
            .on(table.user_id)
            .where(sql`${table.user_id} is not null`),
        oneOf("analytics_visits_device_check", table.device, DEVICES)
    ]
)

// What happened on the site, an event a row: a page a visitor viewed or
// left, a click, an error, an event of the app's own from a page
// (`track()`), and what only the server knows, like a sign-up
// (backend/visits/record.ts). A page's belong to a visit; the server's
// don't. Kept `KEEP_EVENTS_FOR`, for good as the template ships
// (backend/visits/prune.ts), and a page's go with their visit.
export const analytics_events = pgTable(
    "analytics_events",
    {
        id: id(),
        source: text({ enum: EVENT_SOURCES }).notNull(),
        // Lowercase words joined by hyphens: `view`, `leave`, `click`,
        // `error`, or the app's own, like `booked-a-call`
        name: text().notNull(),
        // The visit a page's event belongs to: null for the server's
        visit_id: uuid().references(() => analytics_visits.id, {
            onDelete: "cascade"
        }),
        // The visitor, as their visit has them. On a server's event, the
        // ID in their `visitor` cookie when the server knows it, which
        // joins it to their visits.
        visitor_id: text(),
        // Whoever was logged in, or whoever a server's event is about
        user_id: uuid().references(() => users.id, { onDelete: "set null" }),
        // The page's path, without its query or fragment, which can hold a
        // token or an address
        path: text(),
        // The rest, flat: a string, number, boolean or null by name
        // (`event_properties` in utilities/schemas/events.ts). Read back
        // through that schema, since an older version may have written it.
        properties: jsonb().notNull().default({}),
        // When it happened: by the server's clock, a page's corrected for
        // how far the browser's clock is off
        occurred_at: timestamp().notNull()
    },
    (table) => [
        // A report's window, and the events old enough to delete
        index("analytics_events_occurred_at_index").on(table.occurred_at),
        // A visit's events, which it's worked out from
        index("analytics_events_visit_id_index").on(table.visit_id),
        // Whose events to unlink when a user is removed
        index("analytics_events_user_id_index")
            .on(table.user_id)
            .where(sql`${table.user_id} is not null`),
        oneOf("analytics_events_source_check", table.source, EVENT_SOURCES)
    ]
)

// Each change to a live setting (utilities/settings/live/,
// backend/settings/), as it was made: never updated or deleted, so the
// table is each setting's history, and its newest row by `key` is its value.
// Going back to an earlier value, or to the default, is a new row.
export const setting_changes = pgTable(
    "setting_changes",
    {
        id: id(),
        // The setting's key, as the code lists it (`claude_model`). A row
        // for a key the code no longer lists stays, and is read by nothing
        key: text().notNull(),
        // Its value from then on, as JSON, checked against the setting's
        // schema as it's set and as it's read; null when it went back to
        // its default
        value: jsonb(),
        // Who changed it, one of the team, null only once their row is gone
        user_id: uuid().references(() => users.id, { onDelete: "set null" }),
        // How: in a browser, by Claude, or with an API token
        // (`SETTING_CHANGE_THROUGH`, utilities/settings/live/)
        through: text({ enum: SETTING_CHANGE_THROUGH }).notNull(),
        // Why, when they said
        note: text(),
        changed_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        oneOf(
            "setting_changes_through_check",
            table.through,
            SETTING_CHANGE_THROUGH
        ),
        // A setting's newest change, and its history, newest first
        index("setting_changes_key_changed_at_index").on(
            table.key,
            table.changed_at
        ),
        index("setting_changes_user_id_index").on(table.user_id)
    ]
)

// Each time someone asked for a job that needs a person's approval
// (backend/jobs/): exactly what they asked for, kept until a person
// approves it, which starts it, or declines it. It's a record and nothing
// more: nothing reads it to start anything, on a timer, as the server starts
// or ever, but the route behind the Approve button
// (backend/jobs/approve.ts). Never deleted, so what was asked and who said
// yes can always be read back.
export const job_requests = pgTable(
    "job_requests",
    {
        id: id(),
        // The job's name, as the code lists it (`prune-sessions`)
        job: text().notNull(),
        // What it was asked for with, exactly as it came, or, to run a
        // stopped run again, what that run was started with: null when that
        // had something JSON here can't hold
        input: jsonb(),
        // The stopped run it was asked to run again, or null for a new start
        retry_of: text(),
        state: text({ enum: JOB_REQUEST_STATES }).notNull().default("waiting"),
        // Who asked, one of the team, null only once their row is gone
        asked_by: uuid().references(() => users.id, { onDelete: "set null" }),
        // How they were logged in (`JOB_ASKED_WITH`, utilities/schemas/jobs.ts)
        asked_with: text({ enum: JOB_ASKED_WITH }).notNull(),
        // Which connected app or API token asked, by its ID, or which one
        // made the link the browser that asked was logged in with; null for
        // someone who logged in themselves
        credential_id: text(),
        // Everyone else who asked for the same while it waited, who may read
        // what came of it as whoever asked first may
        also_asked_by: uuid().array().notNull().default(sql`'{}'::uuid[]`),
        asked_at: timestamp().notNull().defaultNow(),
        // Who approved or declined it, and when: for one approved, as they
        // pressed Approve, just before the numbers were worked out for the
        // last time
        decided_by: uuid().references(() => users.id, { onDelete: "set null" }),
        decided_at: timestamp(),
        // The numbers they approved, as the page showed them, which its run
        // keeps to (`approved_dry_run` in backend/jobs/approved.ts): null
        // until it's approved, and for one approved before they were kept
        approved_dry_run: jsonb(),
        // The run approving it started, or started again
        run_id: text()
    },
    (table) => [
        oneOf("job_requests_state_check", table.state, JOB_REQUEST_STATES),
        oneOf(
            "job_requests_asked_with_check",
            table.asked_with,
            JOB_ASKED_WITH
        ),
        // The ones waiting, newest first, and the same one asked for again
        index("job_requests_state_asked_at_index").on(
            table.state,
            table.asked_at
        ),
        index("job_requests_asked_by_index").on(table.asked_by),
        index("job_requests_decided_by_index").on(table.decided_by)
    ]
)

// Each webhook another service posted the app, at /api/webhooks/<source>
// (backend/webhooks/), kept as it came before anything else happens to it,
// so a delivery that was refused or failed can be read, and checked again,
// with SQL. Kept `KEEP_DELIVERIES_FOR` (backend/webhooks/prune.ts).
export const webhook_deliveries = internal.table(
    "webhook_deliveries",
    {
        id: id(),
        // Its source's name, the path's last part (`stripe`)
        source: text().notNull(),
        received_at: timestamp().notNull().defaultNow(),
        // The sender's own ID for it, which it sends again with a retry
        // (Standard Webhooks' `webhook-id`), when it has one
        delivery_id: text(),
        // Its headers, by their lowercase names, but for any that would let
        // someone in (`authorization`, `cookie`)
        headers: jsonb().notNull(),
        // Its body, exactly as it came, which its signature is over
        body: text().notNull(),
        // What came of it (utilities/webhooks.ts)
        outcome: text({ enum: WEBHOOK_OUTCOMES }).notNull().default("received"),
        // Why it was refused or failed, for whoever reads it
        problem: text(),
        // The events it queued, each with the runs it queued (`[{ name,
        // runs }]`), read back through `queued_events` in
        // backend/webhooks/deliveries.ts
        events: jsonb().notNull().default([])
    },
    (table) => [
        oneOf(
            "webhook_deliveries_outcome_check",
            table.outcome,
            WEBHOOK_OUTCOMES
        ),
        // The deliveries old enough to delete
        index("webhook_deliveries_received_at_index").on(table.received_at),
        // A source's deliveries, and a delivery's retries, by the sender's ID
        index("webhook_deliveries_source_delivery_id_index").on(
            table.source,
            table.delivery_id
        )
    ]
)

// The server's own key pairs for Web Push (backend/push/keys.ts), by what
// each is for: `vapid`, the pair that signs every notification the app
// sends, so a browser's push service takes them only from this app. Made
// the first time it's needed, by whichever server asks first: each inserts
// one, keeping whatever's there (`on conflict do nothing`), and reads back
// the one kept, so every server and every deploy sign with the same pair,
// with nothing to set on Railway. The private half never leaves the server.
export const push_keys = internal.table("push_keys", {
    name: text().primaryKey(),
    // Both halves of a P-256 pair in URL-safe base64, as browsers take the
    // public half and the web-push package the private
    public_key: text().notNull(),
    private_key: text().notNull(),
    created_at: timestamp().notNull().defaultNow()
})

// Each browser one of the team turned notifications on in
// (backend/push/): where its push service takes pushes for it, a URL only
// it and the service know, and the keys a notification is encrypted for,
// so the service carries it without reading it. A browser is one person's
// at a time: turned on by someone else, it's theirs. It lasts as long as
// the session it was turned on in (`session_hash`, `cascade`), so however
// that ends, logged out of there or from another browser's account page,
// someone else logging in there, or its person taken off the team, the
// browser gets no more. Deleted too when it's turned off, when its push
// service says it's gone, and with its person (`cascade`).
export const push_subscriptions = internal.table(
    "push_subscriptions",
    {
        endpoint: text().primaryKey(),
        user_id: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        session_hash: text()
            .notNull()
            .references(() => sessions.token_hash, { onDelete: "cascade" }),
        p256dh: text().notNull(),
        auth: text().notNull(),
        created_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        index("push_subscriptions_user_id_index").on(table.user_id),
        index("push_subscriptions_session_hash_index").on(table.session_hash)
    ]
)

// How often each network has done something that's limited, like sending a
// form (backend/rate-limits/): a count over a window, by what's limited
// (`bucket`) and a hash of who did it (`key`), never their address itself.
// A row whose window ended a day ago is deleted as the next one is counted.
export const rate_limits = internal.table(
    "rate_limits",
    {
        bucket: text().notNull(),
        key: text().notNull(),
        window_started_at: timestamp().notNull(),
        count: integer().notNull()
    },
    (table) => [
        primaryKey({ columns: [table.bucket, table.key] }),
        index("rate_limits_window_started_at_index").on(table.window_started_at)
    ]
)
