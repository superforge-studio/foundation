import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { cn } from "cn"
import { History, Pencil } from "lucide-react"
import { useId, useState } from "react"
import { z } from "zod"
import { Button } from "@/frontend/components/primitives/button"
import { Input } from "@/frontend/components/primitives/input"
import { Label } from "@/frontend/components/primitives/label"
import { Textarea } from "@/frontend/components/primitives/textarea"
import { useSession } from "@/frontend/queries/auth"
import { failureOf } from "@/frontend/queries/failures"
import {
    changeSetting,
    type LiveSettingShown,
    liveSettingsQuery,
    type SettingChangeShown,
    settingChangesQuery
} from "@/frontend/queries/settings"
import { allows } from "@/utilities/permissions"
import { card, EmptyCard, Skeleton } from "../layout"
import { useNow } from "../marks"
import { CopyPrompt } from "../prompt"
import { CouldNotLoad, textButton } from "../shell"
import { moment, since } from "../words"
import { PartSection } from "./part"

// Settings' Preferences: the live settings, what the app reads while it
// runs, each as the code lists it (utilities/settings/live/), with its value
// next to its default, an edit, and its history, with Restore on any earlier
// value. A change takes effect in every server process at once, with no
// deploy (backend/settings/). Shown to a role that reads the `settings`
// area, and changed by one that writes it.

// The prompt that has Claude Code list a live setting, for an app with none
const FIRST_SETTING_PROMPT =
    "Add a live setting to this app, in source/utilities/settings/live/app.ts, as backend/settings/README.md says: <what it is, like the model a feature asks>. Read it with setting(key) where it's used."

/** What Settings' list says of the preferences: how many there are. */
export function PreferencesLine() {
    const session = useSession()
    const settings = useQuery(liveSettingsQuery)
    const count = settings.data?.length
    if (count === undefined || session.status !== "logged-in") {
        return null
    } else if (count === 0) {
        return "None yet"
    } else {
        return allows(session.permissions, "settings", "write")
            ? `${count} you can change here`
            : `${count} you can see here`
    }
}

/** The preferences, each with its value, its edit and its history. */
export function LiveSettings() {
    const session = useSession()
    const settings = useQuery(liveSettingsQuery)
    const now = useNow()
    if (session.status !== "logged-in") {
        return null
    }
    const may_change = allows(session.permissions, "settings", "write")
    return (
        <PartSection
            title="Preferences"
            note={
                may_change
                    ? "What you can change here yourself. A change takes effect at once, and an app you've connected, like Claude, can make one too, as you."
                    : "How the app is set to work. Your role can see these, and not change them."
            }
        >
            {settings.isPending ? (
                <Skeleton className="h-28" />
            ) : settings.isError ? (
                <CouldNotLoad
                    what="The list of preferences"
                    onRetry={() => settings.refetch()}
                />
            ) : settings.data.length === 0 ? (
                <div className="flex flex-col gap-3">
                    <EmptyCard>
                        None yet. A preference is something the app looks up as
                        it works, like which AI model a feature asks.
                        {may_change &&
                            " Claude Code adds one, and then you change it here."}
                    </EmptyCard>
                    {may_change && (
                        <CopyPrompt
                            track="settings-live-first"
                            prompt={FIRST_SETTING_PROMPT}
                            look="text"
                        />
                    )}
                </div>
            ) : (
                <ul className={cn(card, "flex flex-col divide-y")}>
                    {settings.data.map((setting) => (
                        <SettingRow
                            key={setting.key}
                            setting={setting}
                            may_change={may_change}
                            now={now}
                        />
                    ))}
                </ul>
            )}
        </PartSection>
    )
}

function SettingRow({
    setting,
    may_change,
    now
}: {
    setting: LiveSettingShown
    may_change: boolean
    now: Date
}) {
    const [editing, setEditing] = useState(false)
    const [history, setHistory] = useState(false)
    const last = setting.last_change
    return (
        <li className="flex flex-col gap-3 px-4 py-4">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
                    <span className="font-medium font-mono text-sm">
                        {setting.key}
                    </span>
                    <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                        {setting.description}
                    </p>
                </div>
                <div className="flex items-center gap-4">
                    {may_change && !editing && (
                        <button
                            data-track="settings-live-edit"
                            type="button"
                            className={cn(
                                textButton,
                                "inline-flex items-center gap-1.5"
                            )}
                            onClick={() => setEditing(true)}
                        >
                            <Pencil aria-hidden className="size-3.5" />
                            Edit
                        </button>
                    )}
                    <button
                        data-track="settings-live-history"
                        type="button"
                        className={cn(
                            textButton,
                            "inline-flex items-center gap-1.5"
                        )}
                        aria-expanded={history}
                        onClick={() => setHistory(!history)}
                    >
                        <History aria-hidden className="size-3.5" />
                        History
                    </button>
                </div>
            </div>
            {editing ? (
                <SettingEditor
                    setting={setting}
                    onClose={() => setEditing(false)}
                />
            ) : (
                <div className="flex flex-col gap-2">
                    <ValueView value={setting.value} lines={setting.lines} />
                    {setting.is_default ? (
                        <p className="text-muted-foreground text-sm">
                            Its default
                        </p>
                    ) : (
                        <details className="text-muted-foreground text-sm">
                            <summary
                                data-track="settings-live-default"
                                className="w-fit cursor-pointer"
                            >
                                Its default
                            </summary>
                            <div className="pt-2">
                                <ValueView
                                    value={setting.default}
                                    lines={setting.lines}
                                />
                            </div>
                        </details>
                    )}
                </div>
            )}
            {setting.problem !== null && (
                <p
                    role="alert"
                    className="text-pretty text-destructive text-sm"
                >
                    {setting.problem}
                </p>
            )}
            {last !== null && (
                <p className="text-pretty text-muted-foreground text-sm">
                    {last.value === null ? "Restored to its default" : "Set"}{" "}
                    {since(last.changed_at, now)} {byWhom(last)}
                    {last.note !== null && <> · “{last.note}”</>}
                </p>
            )}
            {history && (
                <SettingHistory setting={setting} may_change={may_change} />
            )}
        </li>
    )
}

// A value as it reads: a string as text, anything else as JSON, an object
// laid out as deep as it goes
function ValueView({
    value,
    lines
}: {
    value: unknown
    lines: LiveSettingShown["lines"]
}) {
    if (typeof value === "string") {
        return lines === "many" || value.includes("\n") ? (
            <p className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">
                {value}
            </p>
        ) : (
            <code className="w-fit break-all rounded-md bg-muted px-2 py-1 font-mono text-sm">
                {value}
            </code>
        )
    } else {
        return (
            <pre className="max-h-60 overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-sm">
                {JSON.stringify(value, null, 2)}
            </pre>
        )
    }
}

// A string schema's choices, when its JSON Schema lists them
const choices_schema = z.object({ enum: z.array(z.string()).min(1) })

// How a value is edited: as text on one line or many, as one of a list's
// choices, or as JSON
function editorFor(setting: LiveSettingShown) {
    const choices = choices_schema.safeParse(setting.schema)
    if (choices.success) {
        return { kind: "choice" as const, choices: choices.data.enum }
    } else if (typeof setting.value === "string") {
        const many =
            setting.lines === "many" ||
            (setting.lines === null &&
                (setting.value.includes("\n") || setting.value.length > 80))
        return { kind: many ? ("lines" as const) : ("line" as const) }
    } else {
        return { kind: "json" as const }
    }
}

function SettingEditor({
    setting,
    onClose
}: {
    setting: LiveSettingShown
    onClose: () => void
}) {
    const ids = useId()
    const query_client = useQueryClient()
    const editor = editorFor(setting)
    const [text, setText] = useState(
        typeof setting.value === "string" && editor.kind !== "json"
            ? setting.value
            : JSON.stringify(setting.value, null, 2)
    )
    const [note, setNote] = useState("")
    const [not_json, setNotJson] = useState<string | null>(null)
    const changing = useMutation({
        ...changeSetting,
        onSuccess: async () => {
            await query_client.invalidateQueries({ queryKey: ["settings"] })
            onClose()
        }
    })
    const failure =
        changing.error === null ? null : failureOf(changing.error).message

    function save() {
        if (editor.kind !== "json") {
            changing.mutate({ key: setting.key, value: text, note })
            return
        }
        try {
            const value: unknown = JSON.parse(text)
            setNotJson(null)
            changing.mutate({ key: setting.key, value, note })
        } catch (error) {
            setNotJson(
                error instanceof Error
                    ? `That isn't JSON: ${error.message}`
                    : "That isn't JSON"
            )
        }
    }

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
                <Label htmlFor={`${ids}-value`}>Value</Label>
                {editor.kind === "choice" ? (
                    <select
                        id={`${ids}-value`}
                        value={text}
                        onChange={(event) => setText(event.target.value)}
                        className="h-10 w-full max-w-md rounded-lg border border-input bg-transparent text-sm outline-none pointer-coarse:text-base focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring dark:bg-input/30"
                    >
                        {editor.choices.map((choice) => (
                            <option key={choice} value={choice}>
                                {choice}
                            </option>
                        ))}
                    </select>
                ) : editor.kind === "line" ? (
                    <Input
                        id={`${ids}-value`}
                        value={text}
                        onChange={(event) => setText(event.target.value)}
                        className="max-w-md font-mono"
                    />
                ) : (
                    <Textarea
                        id={`${ids}-value`}
                        value={text}
                        onChange={(event) => setText(event.target.value)}
                        spellCheck={editor.kind === "lines"}
                        className={cn(
                            "max-h-96 min-h-32",
                            editor.kind === "json" && "font-mono"
                        )}
                    />
                )}
                {editor.kind === "json" && (
                    <p className="text-pretty text-muted-foreground text-sm">
                        As JSON. The app checks it against what the setting
                        takes before it's kept.
                    </p>
                )}
            </div>
            <div className="flex flex-col gap-2">
                <Label htmlFor={`${ids}-note`}>Why (optional)</Label>
                <Input
                    id={`${ids}-note`}
                    value={note}
                    maxLength={1000}
                    onChange={(event) => setNote(event.target.value)}
                    className="max-w-md"
                />
            </div>
            {(not_json ?? failure) !== null && (
                <p
                    role="alert"
                    className="whitespace-pre-wrap text-pretty font-medium text-destructive text-sm"
                >
                    {not_json ?? failure}
                </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
                <Button
                    data-track="settings-live-save"
                    size="sm"
                    disabled={changing.isPending}
                    onClick={save}
                >
                    {changing.isPending ? "Saving…" : "Save"}
                </Button>
                <Button
                    data-track="settings-live-cancel"
                    variant="outline"
                    size="sm"
                    disabled={changing.isPending}
                    onClick={onClose}
                >
                    Cancel
                </Button>
                {!setting.is_default && (
                    <button
                        data-track="settings-live-restore-default"
                        type="button"
                        className={textButton}
                        disabled={changing.isPending}
                        onClick={() =>
                            changing.mutate({
                                key: setting.key,
                                value: null,
                                note
                            })
                        }
                    >
                        Restore its default
                    </button>
                )}
            </div>
        </div>
    )
}

// A setting's changes, newest first, each with Restore but the newest,
// which is its value now
function SettingHistory({
    setting,
    may_change
}: {
    setting: LiveSettingShown
    may_change: boolean
}) {
    const query_client = useQueryClient()
    const changes = useQuery(settingChangesQuery(setting.key))
    const restoring = useMutation({
        ...changeSetting,
        onSuccess: () =>
            query_client.invalidateQueries({ queryKey: ["settings"] })
    })
    if (changes.isPending) {
        return <Skeleton className="h-20" />
    } else if (changes.isError) {
        return (
            <CouldNotLoad
                what="Its history"
                onRetry={() => changes.refetch()}
            />
        )
    } else if (changes.data.length === 0) {
        return (
            <p className="text-muted-foreground text-sm">
                Never changed: it's had its default from the start.
            </p>
        )
    }
    return (
        <div className="flex flex-col gap-2">
            {restoring.error !== null && (
                <p
                    role="alert"
                    className="text-pretty font-medium text-destructive text-sm"
                >
                    {failureOf(restoring.error).message}
                </p>
            )}
            <ol className="flex flex-col gap-4 border-l pl-4">
                {changes.data.map((change, index) => (
                    <li key={change.id} className="flex flex-col gap-1.5">
                        <p className="text-pretty text-sm">
                            <span className="font-medium">
                                {moment(change.changed_at)}
                            </span>{" "}
                            <span className="text-muted-foreground">
                                {byWhom(change)}
                                {index === 0 && " · now"}
                            </span>
                        </p>
                        {change.note !== null && (
                            <p className="text-pretty text-muted-foreground text-sm">
                                “{change.note}”
                            </p>
                        )}
                        {change.value === null ? (
                            <p className="text-sm">Back to its default</p>
                        ) : (
                            <ValueView
                                value={change.value}
                                lines={setting.lines}
                            />
                        )}
                        {!change.fits && (
                            <p className="text-pretty text-muted-foreground text-sm">
                                No longer fits what the setting takes, so it
                                can't be restored.
                            </p>
                        )}
                        {may_change && index > 0 && change.fits && (
                            <button
                                data-track="settings-live-restore"
                                type="button"
                                className={cn(textButton, "w-fit")}
                                disabled={restoring.isPending}
                                onClick={() =>
                                    restoring.mutate({
                                        key: setting.key,
                                        value: change.value,
                                        note: `Restored the value from ${moment(change.changed_at)}`
                                    })
                                }
                            >
                                Restore
                            </button>
                        )}
                    </li>
                ))}
            </ol>
        </div>
    )
}

// Who made a change, and how
function byWhom(change: SettingChangeShown) {
    const who =
        change.changed_by === null
            ? "by someone no longer here"
            : `by ${change.changed_by.name ?? change.changed_by.email}`
    if (change.through === "claude") {
        return `${who}, through a connected app`
    } else if (change.through === "api-token") {
        return `${who}, with an API token`
    } else {
        return who
    }
}
