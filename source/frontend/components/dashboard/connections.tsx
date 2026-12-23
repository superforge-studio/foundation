import { useMutation, useQuery } from "@tanstack/react-query"
import { cn } from "cn"
import { Bot } from "lucide-react"
import {
    type AgentConnection,
    accountConnectionsQuery,
    endAgentConnection
} from "@/frontend/queries/agents"
import { failureOf } from "@/frontend/queries/failures"
import { isOnThisComputer } from "@/utilities/schemas/agents"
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
            note="The apps you've let in to work here as you, like Claude. To connect one, start in that app, and a page opens that asks whether to let it in."
        >
            {connections.isPending ? (
                <Skeleton className="h-16" />
            ) : connections.isError ? (
                <p role="alert" className="text-destructive text-sm">
                    Your connected apps didn't load. Try again in a moment.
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
                                <ConnectedApp connection={connection} />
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

// Which app it is. One Infra hasn't checked gave its own name, so it's in
// quotes, with where its access goes, whole, which is what says whose it is
export function ConnectedApp({
    connection
}: {
    connection: Pick<
        AgentConnection,
        "client_name" | "client_checked" | "client_host" | "scopes"
    >
}) {
    const { client_name, client_checked, client_host, scopes } = connection
    const reading = scopes.includes("act") ? "" : ", reading only"
    if (client_checked) {
        return (
            <span className="text-sm">
                {client_name}
                {reading}
            </span>
        )
    } else {
        return (
            <>
                <span className="wrap-anywhere text-sm">
                    “<bdi>{client_name}</bdi>”{reading}
                </span>
                <span className="wrap-anywhere text-destructive text-xs">
                    Not checked by us.{" "}
                    {client_host === null
                        ? "We don't know where its access goes."
                        : isOnThisComputer(client_host)
                          ? `Its access goes to an app on your computer, ${client_host}.`
                          : `Its access goes to ${client_host}.`}
                </span>
            </>
        )
    }
}
