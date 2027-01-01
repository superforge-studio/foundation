# Live settings

Settings the app reads while it runs, changed on Settings' Preferences
or by an agent through the API, which take effect at once in every server
process, with no deploy and no Railway variable. Mostly the choices around
a model that change on the fly: which language model a feature asks,
which image model, a voice agent's voice and model, and the small pieces
of configuration around them, like an ElevenLabs agent's ID, voice ID and
the business's own instructions, kept together as one object.

Every other setting is in code (`utilities/settings/index.ts`), changed
by a pull request. The template lists one live setting of its own,
`job_approval_limit`: the most a job may be expected to cost before a
person has to approve it (`backend/jobs/README.md`, "Approval").

```text
 utilities/settings/live/app.ts        the code lists each one: key, description, zod schema, default
 PUT /api/settings/:key  ──► setting_changes (a new row) + announce "settings" (NOTIFY live)
                                         │
             every server process ◄──────┘  reads the values again (values.ts)
             setting("claude_model")        synchronous, from memory
```

- **`utilities/settings/live/`**: `define.ts`, what a live setting is
  (`LiveSetting`, `liveSetting()`), and `index.ts`, `LIVE_SETTINGS`, the
  template's (`TEMPLATE_LIVE_SETTINGS`) and then this app's own, in
  `app.ts`, which can't take the place of one of the template's.
- **`values.ts`**: `LiveValues`, the values one process holds in memory;
  `setting(key)`, what the code reads one with; and `followSettings()`,
  which the server calls as it starts (`source/node.ts`, and a dev server
  as it loads `source/server.ts`).
- **`read.ts`**: each setting's newest change, which is its value, and its
  history, every value read through its setting's schema.
- **`change.ts`**: `changeSetting`, a new row and its announcement, in one
  transaction.
- **`routes.ts`**: the routes, under `/api/settings`.

## Declaring one

A setting is listed in `utilities/settings/live/app.ts`, by its key, with
what it does, its type as a zod schema and its default:

```typescript
import { z } from "zod"
import { liveSetting, type LiveSettings } from "./define"

export const APP_LIVE_SETTINGS = {
    // A model's name, a string
    claude_model: liveSetting({
        description:
            "The Claude model every question to Claude asks, unless the code names its own",
        schema: z.string().min(1),
        default: "claude-opus-5-5",
        lines: "one"
    }),
    // A voice agent's configuration, one object
    phone_agent: liveSetting({
        description:
            "The ElevenLabs voice agent that answers the phone: which agent, its voice and model, and the business's own instructions",
        schema: z.object({
            agent_id: z.string().min(1),
            voice_id: z.string().min(1),
            model: z.string().min(1),
            instructions: z.string().max(10_000)
        }),
        default: {
            agent_id: "agent_…",
            voice_id: "voice_…",
            model: "eleven_flash_v2_5",
            instructions: "Greet the caller by the business's name."
        }
    })
} satisfies LiveSettings
```

Then the code reads it where it uses it, each time:

```typescript
import { setting } from "@/backend/settings/values"

const model = setting("claude_model") // typed by its schema: string
const { agent_id, voice_id } = setting("phone_agent")
```

- **Read it where it's used, never as a constant when a module loads**:
  `const MODEL = setting("claude_model")` at the top of a file reads it
  once, and a change never reaches it.
- **The key never changes** once a value is set under it, since the
  values are kept by it: lowercase words joined by underscores.
- **A value is JSON**: a string, a number, or an object as deep as the
  setting needs, never null, which stands for the default. The admin edits
  a string as text (`lines: "one"` or `"many"`, for the business's own
  words in a prompt), a number in a short box, a list of choices
  (`z.enum`) as a menu, and anything else as JSON. The schema mustn't
  transform what it's given, since what it answers is what's kept and read
  back through it.
- **`name`** is what Preferences calls it, for whoever runs the business.
  Without one, it shows its key.
- **`unit: "dollars"`** is for a number that's an amount of money, which
  reads as "$5" and is edited as one.
- **`people_only: true`** is for one that holds Claude or an API token
  back, like the approval limit: only a person logged in themselves may
  change it or put it back to its default. Claude and an API token are
  refused, 403 `browser-only`, and a browser logged in with a link one of
  them made, 403 `email-login-needed`.
- **A prompt's own words only.** Where a prompt has the business's own
  instructions, those can be live text; the frame around them, which
  matches the shape of the answer the code expects, stays in code, since
  changing one without the other breaks the answer.

### What may be live

**A setting can be live only if changing it, and changing it back, is
safe, and the server reads it at the moment it uses it.** So none of the
settings in `utilities/settings/index.ts` is:

- The site's title, whom it remembers (`visitor_mode`) and the
  notifications prompt are read in the browser's bundle, built once.
- How long things are kept is read once, as constants, when a module
  loads, and shortening one deletes data for good at the next hourly
  prune.
- Whom the site remembers and how long an IP address is kept are privacy
  choices, which go through a reviewed change.

**Never a secret.** A key stays a Railway variable, and a definition has
no secret type: a live setting's value shows on Settings, in its history,
and to Claude. Turning a feature on or off isn't one either, since setting
it up takes prompting and code anyway.

## The values in each process

`setting(key)` is synchronous: each server process keeps the values in
memory (`LiveValues`), read from the database before it answers its first
request, and again the moment a change is announced on the `live` channel
(`backend/live/`), whichever process saved it, the old and new
deployments side by side alike, as well as when the listener says it may
have missed one and every minute regardless. A change also reads the
values again at once in the process that saved it, so its next read has
it.

**A bad value never breaks the app.** A write that doesn't fit the
setting's schema is refused, 400 `does-not-fit`, saying why. A stored
value that no longer fits, say once a release changed its type, is read
as the default and logged once (`A live setting's value no longer fits`),
and `GET /api/settings` says so in its `problem`. A read that fails keeps
the values there are. Before the first read, and in a test, a setting is
its default.

## The table

`setting_changes`, in `public`: each change as it was made, never updated
or deleted, so it's the history. A key's newest row is its value: `value`,
JSON, or null for a change back to the default; who (`user_id`) and how
(`through`: `browser`, `claude` or `api-token`); when; and why (`note`).
Changes to one key are made one at a time, each later than the one before
even within a millisecond. Restoring an earlier value is a new row. It's
unseeded, so a new checkout runs on the defaults.

## The routes

For a role that reaches the `settings` area: the owner, and a member only
once the app's `roles` give it (`backend/auth/app.ts`). Claude and an API
token act as the person who allowed them, and need `act` to change one.
The app's MCP lists them like any other route.

- **`GET /api/settings`**: each setting, in the order the code lists them,
  with its `name`, `description`, `unit` and `people_only`, its `schema`
  as JSON Schema, its `default`, its `value` now, `is_default`, `problem` (why the value set isn't used, or
  null) and its `last_change`.
- **`GET /api/settings/:key/changes`**: its changes, newest first, the last
  200, each with its `value` (null for the default), whether it `fits` the
  schema now, its `note`, `through`, `changed_at` and `changed_by`.
- **`PUT /api/settings/:key`** with `{ "value": …, "note": "why" }`: sets
  it. 400 `does-not-fit` for a value its schema refuses, 404 `not-found`
  for a key the code doesn't list, and 403 for one only a person may change
  (`people_only`, above).
- **`DELETE /api/settings/:key?note=why`**: puts it back to its default.

## On Settings

Settings calls them Preferences
(`frontend/components/dashboard/settings/live.tsx`): each setting's value
next to its default, with Edit for a role that may change it, and History,
with Restore on any earlier value that still fits. Until the app lists one
of its own, it has a prompt that adds one. Every admin open on it reads it again when one changes
(`settings`, `frontend/live/queries.ts`).

## Tests

`tests/settings.test.ts`, on definitions only the tests list, a model's
name and a voice agent's object: listing, setting a string and a nested
object, refusing what doesn't fit, the history and the default, a stored
value that no longer fits, the `settings` area, an API token with and
without `act`, another process's values following a change, and that
every setting the app lists has a key that fits and a default its schema
takes.
