/**
 * A random UUID (version 4), in any page. `crypto.randomUUID` is missing
 * from a page that isn't on HTTPS or localhost, like a dev server opened
 * from a phone by its address, where `crypto.getRandomValues` still is.
 */
export function uuid(): string {
    if (typeof crypto.randomUUID === "function") {
        return crypto.randomUUID()
    }
    // Version 4 and its variant, as RFC 9562 places them
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    const hex = Array.from(bytes, (byte, index) => {
        const set =
            index === 6
                ? (byte & 0x0f) | 0x40
                : index === 8
                  ? (byte & 0x3f) | 0x80
                  : byte
        return set.toString(16).padStart(2, "0")
    }).join("")
    return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20)
    ].join("-")
}
