import {
    MutationObserver,
    QueryClient,
    QueryClientProvider
} from "@tanstack/react-query"
import { act, createElement, useLayoutEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { renderToString } from "react-dom/server"
import { expect, onTestFinished, test, vi } from "vitest"
import {
    RetrySession,
    SessionContent
} from "@/frontend/components/site/session"
import { every } from "@/utilities/permissions"
import {
    logOut,
    type Session,
    type SessionAnswer,
    sessionQuery,
    useSession
} from "../auth"

// What useSession() tells a page drawn over the HTML the server drew for a
// visitor. React hydrates a page with each store's server snapshot, as it
// draws the server's own HTML, so a render on the server stands in for one
// that hydrates here: the tests run in Node, with no page to hydrate.

// Someone on the team, as GET /api/auth/session answers them
const LOGGED_IN: SessionAnswer = {
    user: {
        id: "00000000-0000-4000-8000-000000000001",
        slug: "ada",
        email: "ada@example.com",
        name: "Ada Lovelace",
        first_name: "Ada",
        last_name: "Lovelace",
        role: "owner",
        phone: null,
        created_at: "2026-11-24T09:00:00.000Z"
    },
    permissions: every("write"),
    scopes: null
}

function Status() {
    return useSession().status
}

// What a page says of who's logged in, drawn with the session's answer
// already in the cache, as the toolbar may have it before the page's own
// part hydrates
function drawnWith(answer: SessionAnswer) {
    const client = new QueryClient()
    client.setQueryData(sessionQuery.queryKey, answer)
    return renderToString(
        createElement(QueryClientProvider, { client }, createElement(Status))
    )
}

test("a page that hydrates is drawn for a visitor, though the browser already knows who's logged in", () => {
    expect(drawnWith(LOGGED_IN)).toBe("loading")
})

// A browser root for React in Node. The screen draws no host elements,
// so only the root needs to take events. Its layout effect stands in for
// a keyboard shortcut, and lets the test edit only a visible screen.
function openPage(client: QueryClient) {
    vi.stubGlobal(
        "document",
        Object.assign(new EventTarget(), {
            createElement: () =>
                Object.assign(new EventTarget(), {
                    ownerDocument: document,
                    nodeType: 1,
                    tagName: "DIV"
                })
        })
    )
    vi.stubGlobal(
        "window",
        Object.assign(new EventTarget(), {
            document,
            HTMLIFrameElement: class {}
        })
    )
    const root = createRoot(document.createElement("div"))
    onTestFinished(async () => {
        await act(() => root.unmount())
        vi.unstubAllGlobals()
    })
    const page: PageState = { session: { status: "loading" }, editor: null }
    root.render(
        createElement(
            QueryClientProvider,
            { client },
            createElement(Page, { page })
        )
    )
    return page
}

type PageState = {
    session: Session
    editor: { text: string; type: (text: string) => void } | null
}

function Editor({ page }: { page: PageState }) {
    const [text, type] = useState("")
    useLayoutEffect(() => {
        page.editor = { text, type }
        return () => {
            page.editor = null
        }
    }, [page, text])
    return null
}

function Screen({ page }: { page: PageState }) {
    return useSession().status === "logged-in"
        ? createElement(Editor, { page })
        : null
}

function Page({ page }: { page: PageState }) {
    const session = useSession()
    useLayoutEffect(() => {
        page.session = session
    }, [page, session])
    if (session.status === "logged-out" || session.status === "loading") {
        return null
    }
    return createElement(SessionContent, {
        session,
        render: () => createElement(Screen, { page })
    })
}

function unavailable() {
    return Response.json(
        { error: { reason: "unavailable", message: "Try later" } },
        { status: 503 }
    )
}

test("a first check that fails offers Retry without opening an editor", async () => {
    const request = vi.fn(async () => unavailable())
    vi.stubGlobal("fetch", request)
    const page = openPage(new QueryClient())
    await vi.waitFor(() => expect(page.session.status).toBe("unavailable"))
    expect(page.editor).toBeNull()
    expect(page.session).not.toHaveProperty("user")
    if (page.session.status !== "unavailable") {
        throw new Error("Expected a retry")
    }
    const retry = renderToString(
        createElement(RetrySession, { session: page.session })
    )
    expect(retry).toContain("Keep this page open and choose Retry")
    request.mockResolvedValueOnce(
        Response.json({ user: null, permissions: null, scopes: null })
    )
    page.session.retry()
    await vi.waitFor(() => expect(page.session.status).toBe("logged-out"))
    expect(page.editor).toBeNull()
    expect(request).toHaveBeenCalledTimes(2)
})

test("a failed recheck hides the screen and stops its effects until the same person retries", async () => {
    const request = vi.fn(async () => Response.json(LOGGED_IN))
    vi.stubGlobal("fetch", request)
    const client = new QueryClient()
    const page = openPage(client)
    await vi.waitFor(() => expect(page.editor?.text).toBe(""))
    page.editor?.type("Unsent draft")
    await vi.waitFor(() => expect(page.editor?.text).toBe("Unsent draft"))
    request.mockRejectedValueOnce(new TypeError("Offline"))
    await client.refetchQueries({ queryKey: sessionQuery.queryKey })
    await vi.waitFor(() => expect(page.session.status).toBe("unavailable"))
    expect(page.editor).toBeNull()
    expect(page.session).not.toHaveProperty("user")
    if (page.session.status !== "unavailable") {
        throw new Error("Expected a retry")
    }
    request.mockResolvedValueOnce(Response.json({}))
    page.session.retry()
    await vi.waitFor(() =>
        expect(
            client.getQueryState(sessionQuery.queryKey)?.errorUpdateCount
        ).toBe(2)
    )
    expect(page.editor).toBeNull()
    page.session.retry()
    await vi.waitFor(() => expect(page.editor?.text).toBe("Unsent draft"))
    expect(page.session.status).toBe("logged-in")
    expect(request).toHaveBeenCalledTimes(4)
})

test.each([
    [
        "expired",
        () => Response.json({ user: null, permissions: null, scopes: null }),
        "logged-out"
    ],
    ["no login", () => new Response(null, { status: 401 }), "logged-out"],
    ["forbidden", () => new Response(null, { status: 403 }), "logged-out"],
    [
        "another person",
        () =>
            Response.json({
                ...LOGGED_IN,
                user: {
                    ...LOGGED_IN.user,
                    id: "00000000-0000-4000-8000-000000000002"
                }
            }),
        "logged-in"
    ],
    [
        "less access",
        () => Response.json({ ...LOGGED_IN, permissions: every("read") }),
        "logged-in"
    ]
] as const)(
    "a definitive check (%s) discards earlier data and drafts",
    async (_reason, answer, expected) => {
        const request = vi.fn(async () => Response.json(LOGGED_IN))
        vi.stubGlobal("fetch", request)
        const client = new QueryClient()
        const page = openPage(client)
        await vi.waitFor(() => expect(page.editor?.text).toBe(""))
        client.setQueryData(["private"], "Earlier data")
        page.editor?.type("Unsent draft")
        await vi.waitFor(() => expect(page.editor?.text).toBe("Unsent draft"))
        request.mockResolvedValueOnce(unavailable())
        await client.refetchQueries({ queryKey: sessionQuery.queryKey })
        await vi.waitFor(() => expect(page.session.status).toBe("unavailable"))
        request.mockResolvedValueOnce(answer())
        await client.refetchQueries({ queryKey: sessionQuery.queryKey })
        await vi.waitFor(() => expect(page.session.status).toBe(expected))
        expect(client.getQueryData(["private"])).toBeUndefined()
        if (expected === "logged-out") {
            expect(page.editor).toBeNull()
            await client.refetchQueries({ queryKey: sessionQuery.queryKey })
        }
        await vi.waitFor(() => expect(page.editor?.text).toBe(""))
    }
)

test("a login check that finishes after logout cannot put the editor back", async () => {
    const request = vi.fn(async () => Response.json(LOGGED_IN))
    vi.stubGlobal("fetch", request)
    const client = new QueryClient()
    const page = openPage(client)
    await vi.waitFor(() => expect(page.editor?.text).toBe(""))
    client.setQueryData(["private"], "Earlier data")
    let finish: () => void = () => {
        throw new Error("No check started")
    }
    request.mockImplementationOnce(
        () =>
            new Promise<Response>((resolve) => {
                finish = () => resolve(Response.json(LOGGED_IN))
            })
    )
    const check = client.refetchQueries({ queryKey: sessionQuery.queryKey })
    request.mockResolvedValueOnce(Response.json({ logged_out: true }))
    await new MutationObserver(client, logOut).mutate(undefined)
    finish()
    await check
    await vi.waitFor(() => expect(page.session.status).toBe("logged-out"))
    expect(page.editor).toBeNull()
    expect(client.getQueryData(sessionQuery.queryKey)).toBeNull()
    expect(client.getQueryData(["private"])).toBeUndefined()
})
