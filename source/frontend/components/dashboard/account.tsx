import { useMutation, useQuery } from "@tanstack/react-query"
import { cn } from "cn"
import { Lock, LogOut, Monitor, Smartphone } from "lucide-react"
import type { ReactNode } from "react"
import { Button } from "@/frontend/components/primitives/button"
import {
    accountSessionsQuery,
    endAccountSession,
    logOutOthers
} from "@/frontend/queries/account"
import { logOut, type SessionUser } from "@/frontend/queries/auth"
import { failureOf } from "@/frontend/queries/failures"
import type { Permissions } from "@/utilities/permissions"
import { ApiTokens } from "./api-tokens"
import { Connections } from "./connections"
import { card, Parts, Section, Skeleton } from "./layout"
import { RoleMark, useNow } from "./marks"
import { Notifications } from "./notifications"
import { AreaLevels } from "./permissions"
import { CopyPrompt } from "./prompt"
import { textButton } from "./shell"
import { describeBrowser, isHandheld, moment, ROLE_NAMES, since } from "./words"

// Someone's own account, whatever their role, which their name at the
// sidebar's foot opens: who they're listed as, with nothing to change
// here, what their role lets them do, the browsers they're logged in on,
// with logging out of the others, notifications in this browser
// (notifications.tsx), the apps they've let in (connections.tsx), and
// their API tokens (api-tokens.tsx).

export function AccountPanel({
    user,
    permissions
}: {
    user: SessionUser
    permissions: Permissions
}) {
    return (
        <Parts>
            <ListedDetails user={user} />
            <WhatYouCanDo user={user} permissions={permissions} />
            <Sessions />
            <Notifications />
            <Connections />
            <ApiTokens />
        </Parts>
    )
}

/**
 * Who they are, as the app's code lists them (backend/auth/app.ts), so
 * nothing here changes: their names, their slug, the address they log in
 * with, their phone, and their role. An owner gets a prompt that has Claude Code change
 * them; anyone else asks an owner.
 */
function ListedDetails({ user }: { user: SessionUser }) {
    const rows: { term: string; value: ReactNode; note?: string }[] = [
        { term: "First name", value: user.first_name },
        { term: "Last name", value: user.last_name },
        {
            term: "Handle",
            value: <span className="font-mono">{user.slug}</span>,
            note: "The short name the app knows you by. It never changes, so what you've done stays under your name."
        },
        {
            term: "Login email",
            value: user.email,
            note: "Your login codes and links go here."
        },
        user.phone === null
            ? {
                  term: "Phone",
                  value: (
                      <span className="font-normal text-muted-foreground">
                          None
                      </span>
                  ),
                  note: "With your cell listed, anything in the app that calls or texts the team can reach you."
              }
            : {
                  term: "Phone",
                  value: <span className="tabular-nums">{user.phone}</span>,
                  note: "Your cell, for anything in the app that calls or texts the team."
              },
        {
            term: "Role",
            value: <RoleMark role={user.role} />,
            note:
                user.role === "owner"
                    ? "You have full access to every part of the app."
                    : "What it lets you do is listed below."
        }
    ]
    return (
        <Section
            title="Your details"
            actions={
                <span className="inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-muted-foreground text-xs">
                    <Lock aria-hidden className="size-3" />
                    Can't be edited here
                </span>
            }
        >
            <dl className={cn(card, "flex flex-col divide-y")}>
                {rows.map(({ term, value, note }) => (
                    <div
                        key={term}
                        className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4"
                    >
                        <dt className="text-muted-foreground">{term}</dt>
                        <dd className="flex min-w-0 flex-col gap-1">
                            <span className="break-words font-medium">
                                {value}
                            </span>
                            {note !== undefined && (
                                <span className="text-pretty text-muted-foreground">
                                    {note}
                                </span>
                            )}
                        </dd>
                    </div>
                ))}
            </dl>
            {user.role === "owner" ? (
                <div className="flex flex-col gap-2">
                    <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                        To change your name, login email or phone, press the
                        button and paste what it copies into Claude Code. It
                        asks what to change, then changes it. A new login email
                        logs you out everywhere and ends your API tokens.
                    </p>
                    <CopyPrompt
                        track="account-copy-change"
                        look="text"
                        label="Copy a change for Claude Code"
                        prompt={`I'm ${user.name ?? user.email}, listed on the team in ACCESS.team in source/backend/auth/app.ts with the slug "${user.slug}". Ask me what to change about my first name, last name, login email or cell phone (listed in E.164, like +15125550143), change it there, keeping my slug as it is, and open a pull request.`}
                    />
                </div>
            ) : (
                <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                    To change your name, login email, phone or role, ask the
                    owner.
                </p>
            )}
        </Section>
    )
}

/**
 * What their role lets them do in each area of the app, as the code gives
 * it (backend/auth/app.ts): what the admin shows them, and what Claude
 * and their API tokens may do as them, at most.
 */
function WhatYouCanDo({
    user,
    permissions
}: {
    user: SessionUser
    permissions: Permissions
}) {
    return (
        <Section
            title="What you can do"
            note={`You're ${user.role === "owner" ? "an" : "a"} ${ROLE_NAMES[user.role].toLowerCase()}. The apps you connect and your API tokens can do no more than this, and only as much as you let them.`}
        >
            <AreaLevels permissions={permissions} />
        </Section>
    )
}

function Sessions() {
    const now = useNow()
    const sessions = useQuery(accountSessionsQuery)
    const end = useMutation(endAccountSession)
    const others = useMutation(logOutOthers)
    const leave = useMutation(logOut)
    const list = sessions.data ?? []
    const has_others = list.some((session) => !session.current)
    const failed = end.error ?? others.error ?? leave.error

    return (
        <Section
            title="Where you're logged in"
            actions={
                has_others && (
                    <button
                        data-track="account-log-out-others"
                        type="button"
                        className={textButton}
                        disabled={others.isPending}
                        onClick={() => others.mutate()}
                    >
                        {others.isPending
                            ? "Logging out…"
                            : "Log out everywhere else"}
                    </button>
                )
            }
        >
            {sessions.isPending ? (
                <Skeleton className="h-32" />
            ) : sessions.isError ? (
                <p role="alert" className="text-destructive text-sm">
                    This list didn't load. Try again in a moment.
                </p>
            ) : (
                <ul className={cn(card, "flex flex-col divide-y")}>
                    {list.map((session) => {
                        const Icon = isHandheld(session.user_agent)
                            ? Smartphone
                            : Monitor
                        return (
                            <li
                                key={session.id}
                                className="flex items-center gap-3 px-4 py-3"
                            >
                                <Icon
                                    aria-hidden
                                    className="size-4 shrink-0 text-muted-foreground"
                                />
                                <div className="flex min-w-0 flex-1 flex-col">
                                    <span className="text-sm">
                                        {describeBrowser(session.user_agent)}
                                    </span>
                                    <span
                                        className="text-muted-foreground text-xs tabular-nums"
                                        title={`Logged in ${moment(session.created_at)}`}
                                    >
                                        {session.current
                                            ? "This browser"
                                            : `Last used ${since(session.renewed_at, now)}`}
                                        {" · "}
                                        logged in{" "}
                                        {since(session.created_at, now)}
                                    </span>
                                </div>
                                {!session.current && (
                                    <button
                                        data-track="account-log-out-browser"
                                        type="button"
                                        className={textButton}
                                        disabled={end.isPending}
                                        onClick={() =>
                                            end.mutate({ id: session.id })
                                        }
                                    >
                                        Log out
                                    </button>
                                )}
                            </li>
                        )
                    })}
                </ul>
            )}
            {failed !== null && (
                <p role="alert" className="text-destructive text-sm">
                    That didn't log out: {failureOf(failed).message}. Try again
                    in a moment.
                </p>
            )}
            <Button
                data-track="account-log-out"
                variant="outline"
                disabled={leave.isPending}
                onClick={() => leave.mutate()}
                className="h-10 w-fit px-4"
            >
                <LogOut aria-hidden />
                {leave.isPending ? "Logging out…" : "Log out of this browser"}
            </Button>
        </Section>
    )
}
