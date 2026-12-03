import type { PushMessage, PushSender, PushTarget } from "../../send"

/**
 * A push service that keeps what it's handed rather than sending it, for a
 * test to put on its `context` in place of the server's (`testApi()`
 * does): each notification, with the browser it was for, in `sent`. It
 * answers `gone` for the endpoints in `gone`, as a push service does for a
 * browser that unsubscribed, and `failed` for those in `failing`.
 */
export function keptPushes(
    options: { gone?: readonly string[]; failing?: readonly string[] } = {}
) {
    const sent: { target: PushTarget; message: PushMessage }[] = []
    const send: PushSender = async (target, message) => {
        sent.push({ target, message })
        if (options.gone?.includes(target.endpoint)) {
            return { ok: false, error: "gone" }
        } else if (options.failing?.includes(target.endpoint)) {
            return { ok: false, error: "failed" }
        } else {
            return { ok: true, data: null }
        }
    }
    return { sent, send }
}
