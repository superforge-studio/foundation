import {
    ALLOW_PAGE_HEADER,
    WARNS_OF_UNCHECKED
} from "@superforge/infra/contract"
import { expect, test, vi } from "vitest"
import { appInfra } from ".."

test("the server tells Infra its Allow page warns of an app it hasn't checked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.stubEnv("INFRA_TEST_KEY", `sf_test_${"a".repeat(32)}`)
    const sent: Request[] = []
    vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
        sent.push(new Request(input, init))
        return Response.json({}, { status: 500 })
    })
    await appInfra().agentRequest("0f3b2c1d-9e8a-4b7c-8d6e-5f4a3b2c1d0e")
    expect(sent.map(({ headers }) => headers.get(ALLOW_PAGE_HEADER))).toEqual([
        WARNS_OF_UNCHECKED
    ])
})
