// This app's own kinds of live change, after the template's
// (./announce.ts): each a word for what changed, which `announce` says the
// moment it's saved, and the admin's open screens read again
// (frontend/live/app.ts lists what each kind reads). The template has
// none of the app's, so this starts empty and no update from it changes
// this file. README.md here has how to add one.

/** This app's own kinds of change, like `"orders"`, after the template's. */
export const APP_LIVE_KINDS = [] as const satisfies readonly string[]
