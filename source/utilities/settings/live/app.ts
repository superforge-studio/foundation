import type { LiveSettings } from "./define"

// Relative, like the rest of utilities/settings/

/**
 * This app's own live settings, after the template's (./index.ts, which
 * says what makes one safe to be live): each by its key, with what it
 * does, its type as a zod schema, and its default. The server reads one
 * where it uses it, `setting("claude_model")` (backend/settings/), never
 * as a constant when a module loads, so a change takes effect at once.
 * Mostly the choices around a model that change on the fly, like:
 *
 *   import { z } from "zod"
 *   import { liveSetting } from "./define"
 *
 *   export const APP_LIVE_SETTINGS = {
 *       // A model's name, a string
 *       claude_model: liveSetting({
 *           description:
 *               "The Claude model every question to Claude asks, unless the code names its own",
 *           schema: z.string().min(1),
 *           default: "claude-opus-5-5",
 *           lines: "one"
 *       }),
 *       // A voice agent's configuration, an object kept together, with the
 *       // business's own words for it; its API key stays a Railway variable
 *       phone_agent: liveSetting({
 *           description:
 *               "The ElevenLabs voice agent that answers the phone: which agent, its voice and model, and the business's own instructions",
 *           schema: z.object({
 *               agent_id: z.string().min(1),
 *               voice_id: z.string().min(1),
 *               model: z.string().min(1),
 *               instructions: z.string().max(10_000)
 *           }),
 *           default: {
 *               agent_id: "agent_…",
 *               voice_id: "voice_…",
 *               model: "eleven_flash_v2_5",
 *               instructions: "Greet the caller by the business's name."
 *           }
 *       })
 *   } satisfies LiveSettings
 *
 * None, as the template ships, since it has no AI of its own.
 */
export const APP_LIVE_SETTINGS = {} satisfies LiveSettings
