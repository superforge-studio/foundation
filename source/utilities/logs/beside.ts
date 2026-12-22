import {
    isEverydayName,
    isNamed,
    isNaming,
    isOAuth,
    isOAuthName,
    isSecretName,
    normalized,
    readsAsWords
} from "./names.ts"
import { isAboutACode, isLoginCode } from "./numbers.ts"

// The secrets an object's fields tell of each other, where a field's own
// name doesn't (./plain.ts). Node runs this file from source, for
// source/tracing.ts, so it imports nothing by `@/`.

/** What an object's fields say of the others beside them. */
export type Beside = {
    /** Whether they say the field `name`, which holds `held`, is a secret */
    isSecret(name: string, held: unknown): boolean
    /** Whether they say a text beside them has a login's code in it */
    about_a_code: boolean
}

/**
 * What `fields` say of each other: OAuth's own beside its `code`, a field
 * that names a password beside its `value`, and a subject about a login's
 * code beside the email's text. With more fields than these (`more`), one
 * that isn't here could say any of it, so all it would hide is hidden.
 */
export function besideOf(
    fields: readonly (readonly [name: string, held: unknown])[],
    more: boolean
): Beside {
    const oauth = more || isOAuth(fields.map(([name]) => name))
    const names = fields.flatMap(([name, held]) =>
        isNaming(name) && typeof held === "string" ? [held.slice(0, 80)] : []
    )
    // What the names say of every value beside them, worked out once,
    // however many of each there are
    const secrets = names.filter(isSecretName)
    const surely = secrets.some((name) => !isEverydayName(name))
    const plain_names = new Set(names.map(normalized))
    const code = plain_names.has("code")
        ? "code"
        : [...plain_names].find((name) => isLoginCode(name, "000000"))

    function isNamedSecret(value: string) {
        return (
            surely ||
            (secrets.length > 0 && !readsAsWords(value)) ||
            (code !== undefined && isLoginCode(code, value))
        )
    }

    return {
        isSecret: (name, held) =>
            (oauth && isOAuthName(name)) ||
            (isNamed(name) && (more || isNamedSecret(startOf(held)))),
        about_a_code:
            more ||
            fields.some(
                ([name, held]) =>
                    /^(?:subject|title)$/i.test(name) &&
                    typeof held === "string" &&
                    isAboutACode(held.slice(0, 300))
            )
    }
}

// The start of what a field holds, as a text: of a list's, its first few
function startOf(held: unknown): string {
    if (typeof held === "string") {
        return held.slice(0, 200)
    } else if (Array.isArray(held)) {
        return held
            .slice(0, 5)
            .map((item) => (typeof item === "string" ? item.slice(0, 40) : ""))
            .join()
    } else {
        return typeof held === "number" ? String(held) : ""
    }
}
