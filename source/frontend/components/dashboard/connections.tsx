import { useMutation, useQuery } from "@tanstack/react-query"
import { cn } from "cn"
import { Bot } from "lucide-react"
import {
    accountConnectionsQuery,
    endAgentConnection
} from "@/frontend/queries/agents"
import { failureOf } from "@/frontend/queries/failures"
import { card, EmptyCard, Section, Skeleton } from "./layout"
import { useNow } from "./marks"
import { textButton } from "./shell"
import { moment, since } from "./words"

// The apps, like Claude, that one of the business's own has let in to the
// app's MCP, on their account page, with disconnecting each
// (backend/agents/). An app connects from its own side, and they allow it on
// the Allow page, so there's nothing to set up here.

export function Connections() {
    const now = useNow()
    const connections = useQuery(accountConnectionsQuery)
    const end = useMutation(endAgentConnection)
    const list = connections.data ?? []

    return (
        <Section
            title="Connected apps"
            note="The apps you've let in to work here as you, like Claude. Connect one from its own side, and it brings you here to allow it."
        >
            {connections.isPending ? (
                <Skeleton className="h-16" />
            ) : connections.isError ? (
                <p role="alert" className="text-destructive text-sm">
                    Your connections didn't load. Try again in a moment.
                </p>
            ) : list.length === 0 ? (
                <EmptyCard>No app is connected yet.</EmptyCard>
            ) : (
                <ul className={cn(card, "flex flex-col divide-y")}>
                    {list.map((connection) => (
                        <li
                            key={connection.id}
                            className="flex items-center gap-3 px-4 py-3"
                        >
                            <Bot
                                aria-hidden
                                className="size-4 shrink-0 text-muted-foreground"
                            />
                            <div className="flex min-w-0 flex-1 flex-col">
                                <span className="text-sm">
                                    {connection.client_name}
                                    {connection.scopes.includes("act")
                                        ? ""
                                        : ", reading only"}
                                </span>
                                <span
                                    className="text-muted-foreground text-xs tabular-nums"
                                    title={`Connected ${moment(connection.created_at)}`}
                                >
                                    Last used{" "}
                                    {since(connection.last_used_at, now)}
                                    {" · "}
                                    connected{" "}
                                    {since(connection.created_at, now)}
                                </span>
                            </div>
                            <button
                                data-track="account-connection-end"
                                type="button"
                                className={textButton}
                                disabled={end.isPending}
                                onClick={() =>
                                    end.mutate({ connection_id: connection.id })
                                }
                            >
                                Disconnect
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {end.error !== null && (
                <p role="alert" className="text-destructive text-sm">
                    That didn't disconnect: {failureOf(end.error).message}. Try
                    again in a moment.
                </p>
            )}
        </Section>
    )
}
