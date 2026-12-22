// This app's own secrets, beside the template's (./secrets.ts): what lets
// someone in or moves money, and that a log, or a trace, must never hold.
// A person's details aren't secrets, and don't go here
// (workbench/writing-code.md, "Logging and tracing"). None, as the template
// ships. Node runs this file from source, so it imports only packages.

/**
 * Names whose values are secret wherever they show: a field that's logged,
 * a column, a parameter in an address, a line of JSON. Case, hyphens and
 * underscores don't matter: `door_code` is `DoorCode` too.
 */
export const APP_SECRET_NAMES: readonly string[] = []

/**
 * Names whose values are secret only in an address, like the `for` of a
 * link that opens someone's own page, where the word alone would hide too
 * much elsewhere.
 */
export const APP_SECRET_PARAMETERS: readonly string[] = []

/**
 * What a secret of this app's looks like, wherever it's written. Only what
 * matches is hidden, so one in an address's path looks behind itself for
 * the path: `/(?<=\/api\/feeds\/)[\w-]+/`. Each runs on what anyone sends,
 * so what repeats in it before something that may not come has a bound:
 * `\s{0,8}`, never `\s*`.
 */
export const APP_SECRET_SHAPES: readonly RegExp[] = []
