import { useQuery } from "@tanstack/react-query"
import { cn } from "cn"
import { Link2, Plus, Undo2 } from "lucide-react"
import { Activity, useEffect, useId, useRef, useState } from "react"
import type { TeamRole } from "@/backend/auth/access"
import { Button } from "@/frontend/components/primitives/button"
import { Input } from "@/frontend/components/primitives/input"
import { Label } from "@/frontend/components/primitives/label"
import { useSession } from "@/frontend/queries/auth"
import { failureOf } from "@/frontend/queries/failures"
import { type Person, usersQuery } from "@/frontend/queries/users"
import { allows, covers } from "@/utilities/permissions"
import { email_address } from "@/utilities/schemas/auth"
import { card, Section, Skeleton, sectionHeading } from "../layout"
import { RoleMark, useNow } from "../marks"
import { RoleLevels } from "../permissions"
import { CopyPrompt } from "../prompt"
import { CouldNotLoad, initials, textButton } from "../shell"
import { ROLE_NAMES, since } from "../words"
import { BringBack } from "./bring-back"
import { LoginLink } from "./login-link"
import { PartSection } from "./part"

// Settings' Team: who logs in to the admin, as the app's code lists them
// (backend/auth/app.ts), each with their role, their phone if the list
// gives one, and when they last logged in, everyone it once listed, taken
// off, and what each role may do. Nobody
// is added or changed here: Add someone writes the prompt that has Claude
// Code list them, in a pull request, for a role that may change the team.
// That role may also make someone a login link to text them (./login-link.tsx),
// when their role does no more than its own, and bring back someone taken
// off, by a prompt too (./bring-back.tsx).

// Every role there is, in ROLE_NAMES's order, the owner's first.
// Object.keys can only say its keys are strings, but they're ROLE_NAMES's
// own, and ROLE_NAMES has one for every role
const ROLES = Object.keys(ROLE_NAMES) as TeamRole[]

/** What Settings' list says of the team: how many are on it. */
export function TeamLine() {
    const users = useQuery(usersQuery)
    const on = users.data?.filter((person) => person.role !== null).length
    if (on === undefined) {
        return null
    } else {
        return on === 1 ? "1 person" : `${on} people`
    }
}

/** The team, owners first, then everyone else on it, then those taken off. */
export function Team() {
    const now = useNow()
    const session = useSession()
    const users = useQuery(usersQuery)
    const [adding, setAdding] = useState(false)
    // Whose login link is being made, or who's being brought back, by
    // their user's ID: one at a time
    const [open, setOpen] = useState<string | null>(null)
    // The query can leave the cache while the admin is hidden. Keep the
    // same rows mounted, with a login link just made, which is shown only
    // once, until the team has been read again.
    const [last, setLast] = useState(users.data)
    if (users.isSuccess && last !== users.data) {
        setLast(users.data)
    }
    const keep_rows =
        last !== undefined &&
        (!users.isError || failureOf(users.error).reason === "unavailable")
    if (session.status !== "logged-in") {
        return null
    }
    const may_add = allows(session.permissions, "team", "write")
    // A link for someone on the list whose role does no more than this
    // one's, as the API allows (backend/users/routes.ts)
    const mayLink = (person: Person) =>
        may_add &&
        person.permissions !== null &&
        covers(session.permissions, person.permissions)
    const people = [...(users.data ?? last ?? [])].sort(
        (a, b) =>
            rank(a) - rank(b) ||
            (a.name ?? a.email).localeCompare(b.name ?? b.email)
    )
    // Each role someone on the team has, with what it lets them do
    const roles = ROLES.flatMap((role) => {
        const permissions = people.find(
            (person) => person.role === role
        )?.permissions
        return permissions === undefined || permissions === null
            ? []
            : [{ role, permissions }]
    })

    return (
        <>
            <PartSection
                title="Team"
                note={
                    may_add
                        ? "Who can log in to the admin. To add someone or take them off, ask Claude Code: it makes the change and puts it live."
                        : "Who can log in to the admin, and what each role can do."
                }
                actions={
                    may_add &&
                    !adding && (
                        <Button
                            data-track="settings-team-add"
                            onClick={() => setAdding(true)}
                        >
                            <Plus aria-hidden />
                            Add someone
                        </Button>
                    )
                }
            >
                {users.isPending && <Skeleton className="h-40" />}
                {users.isError && (
                    <CouldNotLoad
                        what="The team"
                        onRetry={() => users.refetch()}
                    />
                )}
                {keep_rows && (
                    <Activity mode={users.isSuccess ? "visible" : "hidden"}>
                        <ul className={cn(card, "flex flex-col divide-y")}>
                            {people.map((person) => (
                                <TeamRow
                                    key={person.id}
                                    person={person}
                                    you={person.id === session.user.id}
                                    now={now}
                                    offer={
                                        person.role === null && may_add
                                            ? "bring-back"
                                            : mayLink(person)
                                              ? "login-link"
                                              : null
                                    }
                                    open={open === person.id}
                                    onOpen={(opening) =>
                                        setOpen(opening ? person.id : null)
                                    }
                                />
                            ))}
                        </ul>
                    </Activity>
                )}
                {adding && (
                    <AddSomeone
                        taken={people.map((person) => person.slug)}
                        onClose={() => setAdding(false)}
                    />
                )}
            </PartSection>
            {users.data !== undefined && roles.length > 0 && (
                <Section
                    title="What each role can do"
                    note="It holds for the apps they connect too, like Claude."
                >
                    <RoleLevels roles={roles} />
                </Section>
            )}
        </>
    )
}

// Where someone sorts: owners, then the rest of the team, then those
// taken off it
function rank(person: Person) {
    if (person.role === "owner") {
        return 0
    } else if (person.role !== null) {
        return 1
    } else {
        return 2
    }
}

function TeamRow({
    person,
    you,
    now,
    offer,
    open,
    onOpen
}: {
    person: Person
    you: boolean
    now: Date
    // What the viewer may do for them, which opens under the row: a login
    // link for someone on the team, or bringing back someone taken off it
    offer: "login-link" | "bring-back" | null
    open: boolean
    onOpen: (open: boolean) => void
}) {
    const off = person.role === null
    const browsers =
        person.sessions === 1 ? "1 browser" : `${person.sessions} browsers`
    const when = off
        ? `Taken off ${since(person.deactivated_at ?? person.created_at, now)}`
        : person.logged_in_at === null
          ? "Hasn't logged in yet"
          : `Logged in ${since(person.logged_in_at, now)}${person.sessions > 0 ? ` · ${browsers}` : ""}`
    return (
        <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
            <span
                aria-hidden
                className={cn(
                    "flex size-8 shrink-0 items-center justify-center rounded-full font-medium text-xs uppercase",
                    off
                        ? "border border-muted-foreground/50 border-dashed text-muted-foreground"
                        : you
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-foreground"
                )}
            >
                {initials(person)}
            </span>
            <span className="flex min-w-0 flex-1 basis-56 flex-col text-sm leading-snug">
                <span
                    className={cn(
                        "flex min-w-0 font-medium",
                        off && "text-muted-foreground"
                    )}
                >
                    <span className="truncate">
                        {person.name ?? person.email}
                    </span>
                    {you && (
                        <span className="shrink-0 whitespace-pre font-normal text-muted-foreground">
                            {" · you"}
                        </span>
                    )}
                </span>
                <span className="flex min-w-0 flex-wrap gap-x-3 text-muted-foreground">
                    <span className="truncate">{person.email}</span>
                    {person.phone !== null && (
                        <a
                            data-track="settings-team-call"
                            href={`tel:${person.phone}`}
                            className="tabular-nums underline decoration-muted-foreground/40 underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
                        >
                            {person.phone}
                        </a>
                    )}
                </span>
            </span>
            <RoleMark role={person.role} />
            <span className="flex w-full flex-col items-start gap-1 @xl:w-56">
                <span className="text-pretty text-muted-foreground text-sm tabular-nums">
                    {when}
                </span>
                {offer !== null && (
                    <button
                        data-track={`settings-team-${offer}`}
                        type="button"
                        className={cn(
                            textButton,
                            "inline-flex items-center gap-1.5"
                        )}
                        aria-expanded={open}
                        onClick={() => onOpen(!open)}
                    >
                        {offer === "login-link" ? (
                            <Link2 aria-hidden className="size-3.5" />
                        ) : (
                            <Undo2 aria-hidden className="size-3.5" />
                        )}
                        {offer === "login-link" ? "Login link" : "Bring back"}
                    </button>
                )}
            </span>
            {open && offer === "login-link" && (
                <LoginLink person={person} onClose={() => onOpen(false)} />
            )}
            {open && offer === "bring-back" && (
                <BringBack person={person} onClose={() => onOpen(false)} />
            )}
        </li>
    )
}

// A slug from someone's names, as auth/app.ts wants one: lowercase words
// joined by hyphens, their first name, with their last name's first letter
// when the first is taken
function slugFor(first: string, last: string, taken: string[]) {
    const word = (value: string) =>
        value
            .trim()
            .toLowerCase()
            .normalize("NFKD")
            .replaceAll(/[^a-z0-9]+/g, "-")
            .replaceAll(/^-+|-+$/g, "")
    const plain = word(first) || "someone"
    const initial = word(last).slice(0, 1)
    if (!taken.includes(plain)) {
        return plain
    } else if (initial !== "" && !taken.includes(`${plain}-${initial}`)) {
        return `${plain}-${initial}`
    } else {
        return word(`${first} ${last}`) || plain
    }
}

// The roles to choose from, the owner's last, since most people added
// aren't owners
const CHOICES = [
    ...ROLES.filter((role) => role !== "owner"),
    ...ROLES.filter((role) => role === "owner")
]

// Adding someone, which only the code can do: the prompt that has Claude
// Code list them in auth/app.ts and ship it (workbench/commit-and-deploy.md)
function AddSomeone({
    taken,
    onClose
}: {
    taken: string[]
    onClose: () => void
}) {
    const ids = useId()
    const section = useRef<HTMLElement>(null)
    const first_input = useRef<HTMLInputElement>(null)
    const [first, setFirst] = useState("")
    const [last, setLast] = useState("")
    const [email, setEmail] = useState("")
    const [role, setRole] = useState<TeamRole>("member")

    useEffect(() => {
        const card_element = section.current
        if (
            card_element !== null &&
            typeof card_element.getBoundingClientRect === "function" &&
            typeof card_element.scrollIntoView === "function"
        ) {
            const box = card_element.getBoundingClientRect()
            if (box.top < 0 || box.bottom > window.innerHeight) {
                card_element.scrollIntoView({ block: "start" })
            }
        }
        if (typeof first_input.current?.focus === "function") {
            first_input.current.focus({ preventScroll: true })
        }
    }, [])

    const slug = slugFor(first, last, taken)
    const name =
        `${first.trim() || "[first name]"} ${last.trim() || "[last name]"}`.trim()
    const address = email.trim() || "[their email]"
    const ready =
        first.trim() !== "" &&
        last.trim() !== "" &&
        email_address.safeParse(email).success
    const prompt = `Add ${name} (${address}) to the team, in ACCESS.team in source/backend/auth/app.ts, with the slug "${slug}"${role === "member" ? "" : ` and the role "${role}"`}, so they can log in to the admin. Open a pull request.`

    return (
        <section
            ref={section}
            aria-labelledby={`${ids}-title`}
            className={cn(card, "scroll-mt-4 flex flex-col gap-5 p-4 sm:p-5")}
        >
            <div className="flex items-center justify-between gap-3">
                <h3 id={`${ids}-title`} className={sectionHeading}>
                    Add someone
                </h3>
                <button
                    data-track="settings-team-add-close"
                    type="button"
                    className={textButton}
                    onClick={onClose}
                >
                    Close
                </button>
            </div>
            <div className="grid gap-4 @lg:grid-cols-2 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto] @2xl:items-end">
                <div className="flex flex-col gap-2">
                    <Label htmlFor={`${ids}-first`}>First name</Label>
                    <Input
                        ref={first_input}
                        id={`${ids}-first`}
                        value={first}
                        onChange={(event) => setFirst(event.target.value)}
                        autoComplete="off"
                        className="h-10"
                    />
                </div>
                <div className="flex flex-col gap-2">
                    <Label htmlFor={`${ids}-last`}>Last name</Label>
                    <Input
                        id={`${ids}-last`}
                        value={last}
                        onChange={(event) => setLast(event.target.value)}
                        autoComplete="off"
                        className="h-10"
                    />
                </div>
                <div className="flex flex-col gap-2">
                    <Label htmlFor={`${ids}-email`}>
                        Email they log in with
                    </Label>
                    <Input
                        id={`${ids}-email`}
                        type="email"
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        autoComplete="off"
                        spellCheck={false}
                        className="h-10"
                    />
                </div>
                <fieldset className="flex flex-col gap-2">
                    <legend className="mb-2 font-medium text-sm leading-none">
                        Role
                    </legend>
                    <div className="flex gap-1.5">
                        {CHOICES.map((value) => (
                            <label key={value} className="flex-1">
                                <input
                                    type="radio"
                                    name={`${ids}-role`}
                                    value={value}
                                    checked={role === value}
                                    onChange={() => setRole(value)}
                                    className="peer sr-only"
                                />
                                <span className="flex h-10 cursor-pointer items-center justify-center whitespace-nowrap rounded-lg border bg-transparent px-3 text-muted-foreground text-sm transition-colors hover:text-foreground peer-checked:border-primary peer-checked:bg-primary peer-checked:font-medium peer-checked:text-primary-foreground peer-checked:hover:text-primary-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-ring">
                                    {ROLE_NAMES[value]}
                                </span>
                            </label>
                        ))}
                    </div>
                </fieldset>
            </div>
            <p className="max-w-prose text-pretty text-sm">
                Give this to Claude Code. It adds them to the team, and puts
                that live once its checks pass. A few minutes later they show up
                above and can log in.
            </p>
            <pre className="whitespace-pre-wrap rounded-lg border bg-muted px-3 py-2.5 text-sm">
                {prompt}
            </pre>
            <div className="flex flex-wrap items-center gap-3">
                <CopyPrompt
                    track="settings-team-copy-add"
                    prompt={prompt}
                    disabled={!ready}
                />
                {!ready && (
                    <p className="text-muted-foreground text-sm">
                        Enter their name and email to copy.
                    </p>
                )}
            </div>
            <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                To take someone off, ask Claude Code the same way. They're
                logged out, and what they did stays under their name.
            </p>
        </section>
    )
}
