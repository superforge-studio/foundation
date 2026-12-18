import { mutationOptions, queryOptions } from "@tanstack/react-query"
import type { InferResponseType } from "hono/client"
import { client } from "@/backend/client"
import { FailedRequest, readFailure } from "./failures"

// The live settings (backend/settings/routes.ts), for Settings' Live
// settings, which a role that reaches the `settings` area sees

/** A live setting, as the API answers it. */
export type LiveSettingShown = InferResponseType<
    typeof client.api.settings.$get,
    200
>["settings"][number]

/** One of a setting's changes, as the API answers it. */
export type SettingChangeShown = InferResponseType<
    (typeof client.api.settings)[":key"]["changes"]["$get"],
    200
>["changes"][number]

/** Every live setting, with its value now: GET /api/settings. */
export const liveSettingsQuery = queryOptions({
    queryKey: ["settings"],
    queryFn: async () => {
        const response = await client.api.settings.$get()
        if (response.status === 200) {
            return (await response.json()).settings
        } else {
            throw new FailedRequest(await readFailure(response))
        }
    }
})

/** A setting's changes, newest first: GET /api/settings/:key/changes. */
export function settingChangesQuery(key: string) {
    return queryOptions({
        queryKey: ["settings", key, "changes"],
        queryFn: async () => {
            const response = await client.api.settings[":key"].changes.$get({
                param: { key }
            })
            if (response.status === 200) {
                return (await response.json()).changes
            } else {
                throw new FailedRequest(await readFailure(response))
            }
        }
    })
}

/**
 * Setting a value, with why, or putting the setting back to its default
 * with `value` null: PUT or DELETE /api/settings/:key.
 */
export const changeSetting = mutationOptions({
    mutationKey: ["settings", "change"],
    mutationFn: async ({
        key,
        value,
        note
    }: {
        key: string
        value: unknown
        note: string
    }) => {
        const response =
            value === null
                ? await client.api.settings[":key"].$delete({
                      param: { key },
                      query: { note }
                  })
                : await client.api.settings[":key"].$put({
                      param: { key },
                      json: { value, note }
                  })
        if (response.status === 200) {
            return (await response.json()).change
        } else {
            throw new FailedRequest(await readFailure(response))
        }
    }
})
