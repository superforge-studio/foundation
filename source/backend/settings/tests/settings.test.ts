import { beforeEach, describe, expect, test, vi } from "vitest"
import { z } from "zod"
import { testLive } from "@/backend/live/tests/support/listener"
import { LiveValues } from "@/backend/settings/values"
import { testApi } from "@/backend/tests/support/api"
import { logInAs } from "@/backend/tests/support/login"
import { setting_changes } from "@/database/schema"
import { api_failure } from "@/utilities/schemas/failures"
import {
    LIVE_SETTINGS,
    type LiveSettings,
    live_setting_key,
    liveSetting
} from "@/utilities/settings/live"

// Live settings through the whole API, on definitions only these tests
// list, since the template lists none of its own: a model's name, a
// string, and a voice agent's configuration, an object

const TEST_SETTINGS = {
    language_model: liveSetting({
        description: "The model a feature asks",
        schema: z.enum(["model-small", "model-large"]),
        default: "model-small",
        lines: "one"
    }),
    voice_agent: liveSetting({
        description: "A voice agent's configuration",
        schema: z.object({
            agent_id: z.string().min(1),
            voice: z.object({ id: z.string().min(1), speed: z.number() }),
            instructions: z.string()
        }),
        default: {
            agent_id: "agent-default",
            voice: { id: "voice-default", speed: 1 },
            instructions: "Greet the caller."
        }
    })
} satisfies LiveSettings

const VOICE = {
    agent_id: "agent-1",
    voice: { id: "voice-1", speed: 1.2 },
    instructions: "Say the business's name.\nThen ask how to help."
}

beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {})
})

// An API with the test's own settings, and an owner logged in
async function setUp() {
    const values = new LiveValues(TEST_SETTINGS)
    const api = await testApi({ live_settings: values })
    const owner = await logInAs(api, "ada@example.com")
    return {
        api,
        values,
        owner,
        headers: { headers: { cookie: owner.cookie } }
    }
}

// A request as a script, with an API token
async function withToken(
    api: Awaited<ReturnType<typeof testApi>>,
    token: string,
    path: string,
    init: { method: string; body?: unknown }
) {
    return await api.api.request(`http://localhost${path}`, {
        method: init.method,
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
    })
}

describe("the app's own definitions", () => {
    test("each has a key that fits, and a default its schema takes", () => {
        const listed: LiveSettings = LIVE_SETTINGS
        for (const [key, definition] of Object.entries(listed)) {
            expect(live_setting_key.safeParse(key).success).toBe(true)
            expect(definition.default).not.toBeNull()
            expect(
                definition.schema.safeParse(definition.default).success
            ).toBe(true)
        }
    })
})

describe("the API", () => {
    test("lists each setting at its default, with its schema", async () => {
        const { api, headers } = await setUp()
        const listed = await api.client.api.settings.$get({}, headers)
        expect(listed.status).toBe(200)
        if (listed.status !== 200) {
            return
        }
        const { settings } = await listed.json()
        expect(settings.map((each) => each.key)).toEqual([
            "language_model",
            "voice_agent"
        ])
        expect(settings[0]).toMatchObject({
            value: "model-small",
            default: "model-small",
            is_default: true,
            last_change: null,
            problem: null,
            lines: "one",
            schema: { enum: ["model-small", "model-large"] }
        })
        expect(settings[1]?.schema).toMatchObject({ type: "object" })
    })

    test("sets a string and a nested object, which the process reads at once", async () => {
        const { api, values, owner, headers } = await setUp()
        const model = await api.client.api.settings[":key"].$put(
            {
                param: { key: "language_model" },
                json: { value: "model-large", note: "Better answers" }
            },
            headers
        )
        expect(model.status).toBe(200)
        if (model.status === 200) {
            expect((await model.json()).change).toMatchObject({
                value: "model-large",
                note: "Better answers",
                through: "browser",
                fits: true,
                changed_by: { id: owner.id }
            })
        }
        expect(values.get("language_model")).toBe("model-large")

        const voice = await api.client.api.settings[":key"].$put(
            { param: { key: "voice_agent" }, json: { value: VOICE } },
            headers
        )
        expect(voice.status).toBe(200)
        expect(values.get("voice_agent")).toEqual(VOICE)

        const listed = await api.client.api.settings.$get({}, headers)
        if (listed.status !== 200) {
            throw new Error("The settings weren't listed")
        }
        const [first, second] = (await listed.json()).settings
        expect(first).toMatchObject({ value: "model-large", is_default: false })
        expect(second).toMatchObject({ value: VOICE, is_default: false })
    })

    test("refuses a value that doesn't fit, a key it doesn't list, and null", async () => {
        const { api, values, headers } = await setUp()
        const wrong = await api.client.api.settings[":key"].$put(
            {
                param: { key: "voice_agent" },
                json: { value: { ...VOICE, voice: { id: "", speed: "fast" } } }
            },
            headers
        )
        expect(wrong.status).toBe(400)
        const failed = api_failure.parse(await wrong.json())
        expect(failed.error.reason).toBe("does-not-fit")
        expect(failed.error.message).toContain("voice")
        expect(values.get("voice_agent")).toEqual(
            TEST_SETTINGS.voice_agent.default
        )

        const unknown = await api.client.api.settings[":key"].$put(
            { param: { key: "no_such_setting" }, json: { value: "x" } },
            headers
        )
        expect(unknown.status).toBe(404)

        const nothing = await api.client.api.settings[":key"].$put(
            { param: { key: "language_model" }, json: { value: null } },
            headers
        )
        expect(nothing.status).toBe(400)
        expect(await api.database.select().from(setting_changes)).toHaveLength(
            0
        )
    })

    test("keeps every change as history, newest first, and goes back to the default", async () => {
        const { api, values, headers } = await setUp()
        const key = { key: "language_model" }
        await api.client.api.settings[":key"].$put(
            { param: key, json: { value: "model-large" } },
            headers
        )
        await api.client.api.settings[":key"].$put(
            { param: key, json: { value: "model-small" } },
            headers
        )
        const restored = await api.client.api.settings[":key"].$delete(
            { param: key, query: { note: "Back to how it was" } },
            headers
        )
        expect(restored.status).toBe(200)
        expect(values.get("language_model")).toBe("model-small")

        const history = await api.client.api.settings[":key"].changes.$get(
            { param: key },
            headers
        )
        expect(history.status).toBe(200)
        if (history.status === 200) {
            const { changes } = await history.json()
            expect(changes.map((change) => change.value)).toEqual([
                null,
                "model-small",
                "model-large"
            ])
            expect(changes[0]?.note).toBe("Back to how it was")
        }
        // Never updated or deleted: three rows, one per change
        expect(await api.database.select().from(setting_changes)).toHaveLength(
            3
        )
    })

    test("reads a stored value that no longer fits as the default, saying why", async () => {
        const { api, values, owner, headers } = await setUp()
        const warned = vi.spyOn(console, "warn").mockImplementation(() => {})
        await api.database.insert(setting_changes).values({
            key: "language_model",
            value: "model-retired",
            user_id: owner.id,
            through: "browser"
        })
        await values.read(api.database)
        expect(values.get("language_model")).toBe("model-small")
        expect(warned).toHaveBeenCalledTimes(1)

        const listed = await api.client.api.settings.$get({}, headers)
        if (listed.status !== 200) {
            throw new Error("The settings weren't listed")
        }
        const [model] = (await listed.json()).settings
        expect(model).toMatchObject({ value: "model-small", is_default: true })
        expect(model?.problem).toContain("no longer fits")
        expect(model?.last_change?.fits).toBe(false)
    })

    test("is the settings area's: a member without it can't read or change", async () => {
        const { api } = await setUp()
        const member = await logInAs(api, "grace@example.com", "member")
        const listed = await api.client.api.settings.$get(
            {},
            { headers: { cookie: member.cookie } }
        )
        expect(listed.status).toBe(403)
        const changed = await api.client.api.settings[":key"].$put(
            {
                param: { key: "language_model" },
                json: { value: "model-large" }
            },
            { headers: { cookie: member.cookie } }
        )
        expect(changed.status).toBe(403)
    })

    test("an API token changes one as its person with act, and only reads without", async () => {
        const { api, values, owner, headers } = await setUp()
        const make = async (scopes: ("read" | "act")[]) => {
            const made = await api.client.api.account.tokens.$post(
                { json: { name: "Script", scopes, expires_in_days: null } },
                headers
            )
            if (made.status !== 200) {
                throw new Error("The test's token wasn't made")
            }
            return (await made.json()).token
        }
        const reading = await make(["read"])
        const listed = await withToken(api, reading, "/api/settings", {
            method: "GET"
        })
        expect(listed.status).toBe(200)
        const refused = await withToken(
            api,
            reading,
            "/api/settings/language_model",
            { method: "PUT", body: { value: "model-large" } }
        )
        expect(refused.status).toBe(403)

        const acting = await make(["read", "act"])
        const changed = await withToken(
            api,
            acting,
            "/api/settings/language_model",
            { method: "PUT", body: { value: "model-large" } }
        )
        expect(changed.status).toBe(200)
        expect(await changed.json()).toMatchObject({
            change: { through: "api-token", changed_by: { id: owner.id } }
        })
        expect(values.get("language_model")).toBe("model-large")
    })
})

describe("every process's values", () => {
    test("follow a change another process saves, the moment it's announced", async () => {
        const { api, headers } = await setUp()
        // Another server process, with its own values and its own listener
        const elsewhere = new LiveValues(TEST_SETTINGS)
        await elsewhere.follow(api.database, testLive(api.database))
        expect(elsewhere.get("voice_agent")).toEqual(
            TEST_SETTINGS.voice_agent.default
        )

        await api.client.api.settings[":key"].$put(
            { param: { key: "voice_agent" }, json: { value: VOICE } },
            headers
        )
        await vi.waitFor(() =>
            expect(elsewhere.get("voice_agent")).toEqual(VOICE)
        )

        await api.client.api.settings[":key"].$delete(
            { param: { key: "voice_agent" }, query: {} },
            headers
        )
        await vi.waitFor(() =>
            expect(elsewhere.get("voice_agent")).toEqual(
                TEST_SETTINGS.voice_agent.default
            )
        )
        elsewhere.stop()
    })

    test("throws for a key no definition lists", () => {
        expect(() => new LiveValues(TEST_SETTINGS).get("nothing")).toThrow()
    })
})
