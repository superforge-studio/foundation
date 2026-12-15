// The names a click on the dashboards is counted by: every button, link,
// menu's item, tab and switch carries one as its `data-track`,
// `<screen>-<action>` in kebab case, like `settings-team-add`, which
// tests/naming.test.ts holds every file of the dashboards to. Most are
// written out where the button is; these work one out from what a button
// is drawn for, like a section's address or a choice's name.

/**
 * A click's name from its words: each part lowercased, anything but
 * letters and digits a hyphen, like `trackName("overview-suggestion",
 * "A list of customers")`, `overview-suggestion-a-list-of-customers`.
 */
export function trackName(...parts: string[]) {
    return parts
        .flatMap((part) => part.toLowerCase().split(/[^a-z0-9]+/))
        .filter((word) => word !== "")
        .join("-")
}

/**
 * The name of a click on a link to a section, from its address: `nav-`
 * and the path's words, like `nav-admin-contacts` for `/admin/contacts`.
 */
export function navTrack(to: string) {
    return trackName("nav", to)
}
