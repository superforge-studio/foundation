import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { keepUp, type Parts } from "../hold"

// When a dev server starts its Postgres again (hold.ts), over a stand-in for
// Postgres. server.test.ts kills a real one.

type World = ReturnType<typeof world>

const MINUTE = 60 * 1000

let closing: (() => Promise<void>)[] = []

beforeEach(() => {
    vi.useFakeTimers()
    for (const method of ["info", "warn", "error"] as const) {
        vi.spyOn(console, method).mockImplementation(() => {})
    }
})

afterEach(async () => {
    await Promise.all(closing.map((close) => close()))
    closing = []
})

// A Postgres that's up, with a dev server holding it
function world() {
    let lose: (() => void) | null = null
    const postgres = {
        up: true,
        can_start: true,
        stopped: false,
        starts: 0,
        connected: () => lose !== null,
        /** It goes down, as when it's killed */
        kill() {
            postgres.up = false
            lose?.()
            lose = null
        }
    }
    const parts: Parts = {
        connect: async () => {
            if (!postgres.up) {
                throw new Error("connect ECONNREFUSED")
            }
            const lost = new Promise<void>((resolve) => {
                lose = resolve
            })
            return { lost, end: async () => postgres.kill() }
        },
        start: async () => {
            postgres.starts += 1
            if (!postgres.can_start) {
                throw new Error("Error: no disk\nits log")
            }
            postgres.up = true
        },
        wasStopped: () => postgres.stopped,
        pause: (milliseconds, signal) =>
            new Promise((resolve, reject) => {
                const timer = setTimeout(resolve, milliseconds)
                signal.addEventListener("abort", () => {
                    clearTimeout(timer)
                    reject(signal.reason)
                })
            })
    }
    const held = keepUp(parts)
    closing.push(held.close)
    return { postgres, held }
}

async function pass(milliseconds: number) {
    await vi.advanceTimersByTimeAsync(milliseconds)
}

// Whether a request that comes now has to wait
function waits({ held }: World) {
    return held.back() !== null
}

describe("keepUp", () => {
    it("holds a connection, and makes no request wait", async () => {
        const it_all = world()
        await pass(MINUTE)
        expect(it_all.postgres.connected()).toBe(true)
        expect(it_all.postgres.starts).toBe(0)
        expect(waits(it_all)).toBe(false)
    })

    it("starts one that was killed, at once, while requests wait", async () => {
        const it_all = world()
        await pass(MINUTE)
        it_all.postgres.kill()
        await vi.waitFor(() => expect(waits(it_all)).toBe(true))
        const back = vi.fn()
        it_all.held.back()?.then(back)
        await pass(1)
        expect(it_all.postgres.starts).toBe(1)
        expect(it_all.postgres.connected()).toBe(true)
        expect(back).toHaveBeenCalled()
        expect(waits(it_all)).toBe(false)
    })

    it("leaves one that was stopped on purpose, and holds it once something starts it", async () => {
        const it_all = world()
        await pass(1)
        it_all.postgres.stopped = true
        it_all.postgres.kill()
        await pass(10 * MINUTE)
        expect(it_all.postgres.starts).toBe(0)
        expect(waits(it_all)).toBe(false)

        it_all.postgres.stopped = false
        it_all.postgres.up = true
        await pass(3000)
        expect(it_all.postgres.connected()).toBe(true)
        expect(it_all.postgres.starts).toBe(0)
    })

    it("stops trying one that can't start, and says why once", async () => {
        const it_all = world()
        await pass(1)
        it_all.postgres.can_start = false
        it_all.postgres.kill()
        await pass(14_000)
        expect(waits(it_all)).toBe(true)
        await pass(60 * MINUTE)
        expect(it_all.postgres.starts).toBe(5)
        expect(waits(it_all)).toBe(false)
        expect(console.error).toHaveBeenCalledTimes(1)

        // Someone put it right: it's held again, with every try to come
        it_all.postgres.can_start = true
        it_all.postgres.up = true
        await pass(3000)
        expect(it_all.postgres.connected()).toBe(true)
        it_all.postgres.kill()
        await pass(1)
        expect(it_all.postgres.starts).toBe(6)
    })

    it("stops trying one that starts and dies again, over and over", async () => {
        const it_all = world()
        await pass(1)
        for (let time = 0; time < 20; time++) {
            it_all.postgres.kill()
            await pass(10_000)
        }
        expect(it_all.postgres.starts).toBe(5)
    })

    it("has every try again once it's been up for a minute", async () => {
        const it_all = world()
        await pass(1)
        for (let time = 0; time < 20; time++) {
            await pass(MINUTE)
            it_all.postgres.kill()
            await pass(1)
            expect(it_all.postgres.connected()).toBe(true)
        }
        expect(it_all.postgres.starts).toBe(20)
    })

    it("holds a request for 15 seconds at most", async () => {
        const it_all = world()
        await pass(1)
        it_all.postgres.can_start = false
        it_all.postgres.kill()
        await vi.waitFor(() => expect(waits(it_all)).toBe(true))
        const back = vi.fn()
        it_all.held.back()?.then(back)
        await pass(14_900)
        expect(back).not.toHaveBeenCalled()
        await pass(100)
        expect(back).toHaveBeenCalled()
    })

    it("starts nothing once the dev server has closed", async () => {
        const up = world()
        await pass(1)
        await up.held.close()
        expect(up.postgres.connected()).toBe(false)

        const down = world()
        await pass(1)
        down.postgres.can_start = false
        down.postgres.kill()
        await pass(1500)
        const { starts } = down.postgres
        await down.held.close()
        await pass(60 * MINUTE)
        expect(down.postgres.starts).toBe(starts)
        expect(up.postgres.starts).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
    })
})
