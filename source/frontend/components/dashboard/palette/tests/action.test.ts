import { act, createElement, useLayoutEffect } from "react"
import { createRoot } from "react-dom/client"
import { expect, onTestFinished, test, vi } from "vitest"
import { FailedRequest } from "@/frontend/queries/failures"
import {
    type PaletteActionState,
    type RunnableItem,
    usePaletteAction
} from "../action"

// How the palette runs an item's `run` action: synchronous ones close at
// once, while async ones like Log out stay open until they succeed, keep
// the palette open with the failure and Retry when they fail, and never
// double-fire while in flight

type Harness = {
    action: PaletteActionState | null
    run: (item: RunnableItem) => void
}

function Host({ close, state }: { close: () => void; state: Harness }) {
    const hook = usePaletteAction(close)
    useLayoutEffect(() => {
        state.action = hook.action
        state.run = hook.run
    })
    return null
}

function mount(close: () => void) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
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
    const state: Harness = { action: null, run: () => {} }
    act(() => {
        root.render(createElement(Host, { close, state }))
    })
    onTestFinished(async () => {
        await act(() => root.unmount())
        vi.unstubAllGlobals()
    })
    return {
        state,
        unmount: () => act(() => root.unmount())
    }
}

function item(run: () => unknown): RunnableItem {
    return {
        key: "you:log-out",
        id: "log-out",
        title: "Log out",
        track: "palette-log-out",
        confirm: "Log out?",
        run
    }
}

test("a synchronous action runs and closes the palette at once", () => {
    const close = vi.fn()
    const ran = vi.fn()
    const { state } = mount(close)
    act(() => {
        state.run(item(ran))
    })
    expect(ran).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(state.action).toBeNull()
})

test("an async action keeps the palette open while running, ignores duplicates and closes on success", async () => {
    const close = vi.fn()
    let finish = () => {}
    const run = vi.fn(
        () =>
            new Promise<void>((resolve) => {
                finish = resolve
            })
    )
    const { state } = mount(close)
    const logout = item(run)
    act(() => {
        state.run(logout)
    })
    expect(close).not.toHaveBeenCalled()
    expect(state.action).toEqual({
        status: "running",
        item: logout,
        failed: null
    })

    // A second press while logging out does nothing
    act(() => {
        state.run(logout)
    })
    expect(run).toHaveBeenCalledOnce()

    await act(async () => {
        finish()
        await Promise.resolve()
    })
    expect(close).toHaveBeenCalledOnce()
    expect(state.action).toBeNull()
})

test("a failed logout keeps the palette open with the failure, and Retry closes once it succeeds", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const close = vi.fn()
    const run = vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockRejectedValueOnce(
            new FailedRequest({
                reason: "unexpected",
                message: "Something went wrong"
            })
        )
        .mockResolvedValueOnce(undefined)
    const { state } = mount(close)
    const logout = item(run)

    await act(async () => {
        state.run(logout)
        await Promise.resolve()
    })
    expect(close).not.toHaveBeenCalled()
    expect(state.action).toEqual({
        status: "failed",
        item: logout,
        message: "The server didn't answer"
    })
    expect(logged).toHaveBeenCalledWith(
        "A palette action failed",
        expect.objectContaining({ item: "palette-log-out" })
    )

    // First Retry fails with the API's own message
    await act(async () => {
        state.run(logout)
        await Promise.resolve()
    })
    expect(close).not.toHaveBeenCalled()
    expect(state.action).toEqual({
        status: "failed",
        item: logout,
        message: "Something went wrong"
    })

    // Second Retry succeeds and closes the palette
    await act(async () => {
        state.run(logout)
        await Promise.resolve()
    })
    expect(run).toHaveBeenCalledTimes(3)
    expect(close).toHaveBeenCalledOnce()
    expect(state.action).toBeNull()
})

test("closing the palette while an async action is in flight doesn't close again once it finishes", async () => {
    const close = vi.fn()
    let finish = () => {}
    const { state, unmount } = mount(close)
    act(() => {
        state.run(
            item(
                () =>
                    new Promise<void>((resolve) => {
                        finish = resolve
                    })
            )
        )
    })
    await unmount()
    await act(async () => {
        finish()
        await Promise.resolve()
    })
    expect(close).not.toHaveBeenCalled()
})
