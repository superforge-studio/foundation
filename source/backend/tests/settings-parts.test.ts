import { beforeEach, expect, test, vi } from "vitest"
import { type Area, every, type Permissions } from "@/utilities/permissions"
import { api_failure } from "@/utilities/schemas/failures"
import { ACCESS } from "../auth/app"
import { testApi } from "./support/api"
import { logInAs } from "./support/login"

// What each of the template's parts of Settings shows
// (frontend/components/dashboard/settings/), refused by the API to a role
// that can't read the part's area, though it may do everything else there
// is: leaving a part out of the list hides it, and this is what protects it

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
})

// The API with a member who has these permissions, and what they're
// answered at each of the addresses the parts read
async function answers(permissions: Permissions) {
    const api = await testApi({
        access: { team: [], roles: { ...ACCESS.roles, member: permissions } }
    })
    const { cookie } = await logInAs(api, "grace@example.com", "member")
    const headers = { headers: { cookie } }
    return {
        team: await api.client.api.users.$get({}, headers),
        preferences: await api.client.api.settings.$get({}, headers),
        history: await api.client.api.settings[":key"].changes.$get(
            { param: { key: "any-setting" } },
            headers
        ),
        change: await api.client.api.settings[":key"].$put(
            { param: { key: "any-setting" }, json: { value: "changed" } },
            headers
        ),
        login_link: await api.client.api.users[":slug"]["login-links"].$post(
            { param: { slug: "grace" }, json: { to: "/admin" } },
            headers
        )
    }
}

const PARTS: readonly {
    area: Area
    refused: (keyof Awaited<ReturnType<typeof answers>>)[]
    answered: keyof Awaited<ReturnType<typeof answers>>
}[] = [
    {
        area: "team",
        refused: ["team", "login_link"],
        answered: "preferences"
    },
    {
        area: "settings",
        refused: ["preferences", "history", "change"],
        answered: "team"
    }
]

test.each(PARTS)(
    "a role that can't read $area is refused all it shows, and nothing else",
    async ({ area, refused, answered }) => {
        const got = await answers({ ...every("write"), [area]: "none" })
        for (const name of refused) {
            const response = got[name]
            expect(response.status, name).toBe(403)
            expect(
                api_failure.parse(await response.json()).error,
                name
            ).toMatchObject({ reason: "not-permitted", area })
        }
        expect(got[answered].status).toBe(200)
    }
)
