// This app's own events that a page sends by itself, as it loads or
// draws, with nobody doing anything, like a form's `form-loaded`: they say
// nothing of whether a person was there, so a robot that sends them still
// reads as one (robots.ts). Every other event of the app's own (`track()`)
// is something a person did, like `form-started`, and makes a visit a
// person's. None, as the template ships.
export const APP_UNPROMPTED_EVENTS: string[] = []
