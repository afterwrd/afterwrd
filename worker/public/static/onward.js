// Kind of file: shared with the Worker (src/tabswitch.js and src/views/nav.js import it) and the browser (ui/tabs.js), behind
// sign-in. The one rule: it can't touch window, document, localStorage, IndexedDB or fetch, or the Worker fails to load.
//
// Going from one header tab to another without piling up history (ui/tabs.js): a short cookie names the page passed
// through and the tab to go on to. It is only ever followed to one of TABS, never to an address the cookie names
// (security review 2026-11 W4), so this list is the guard, and it is written here, once, for all three places that check
// it: src/tabswitch.js (the answer for that page), nav.js's script in every page's head, and ui/tabs.js (back/forward cache).
// A new tab goes here and in the menu (nav.js ownerMain, in this order; test/e2e/logic.mjs checks they agree).

export const TABS = ["/photos", "/friend", "/groups", "/events", "/activity"];
export const ONWARD_COOKIE = "afterwrd_onward";
