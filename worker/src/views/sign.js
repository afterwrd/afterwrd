// The data-sign-* attributes of a form the browser signs before it's sent (ui/sign.js reads them): what a record says
// besides its words. They are the contract with that script, so they're written here and nowhere else; each value is
// escaped (attrs), because what a friend's or a group's site said can reach any of them (its item, its host, or where
// its list is up to).
import { attrs } from "./html.js";

/**
 * The attributes for a record of `kind` on item `item`, from where its list is up to (`list`: {host, seen, mine}: the host's
 * identity, a point in the list it was last known to be at, and this person's newest record on it). One date of a
 * repeating event is signed on that date's own list, which may have nothing yet (no `seen`).
 * `version`: the item's version, for a vote or an answer; `about`: the record acted on (a comment's, or the item's
 * own); `group`: the group's id here, for an admin's act; `date`: one date of a repeating event; `post`: {item, list}:
 * the post a photo is in, for the delete that changes it too (`photo-delete`).
 * @param {string} kind
 * @param {{ host: string, seen?: { n: number, h: string } | null, mine?: string | null }} list
 * @param {string} item
 * @param {{ version?: number | string | null, about?: string | null, group?: string | number | null, date?: string | null,
 *   post?: { item: string, list: { host: string, seen: { n: number, h: string }, mine?: string | null } } }} [more]
 */
export const signAttrs = (kind, list, item, { version = null, about = null, group = null, date = null, post = null } = {}) => attrs({
  "data-sign": kind, "data-sign-item": item, "data-sign-host": list.host, "data-sign-seen-n": list.seen?.n ?? "",
  "data-sign-seen-h": list.seen?.h ?? "", "data-sign-prev": list.mine ?? "", "data-sign-version": version || null,
  "data-sign-about": about || null, "data-sign-group": group || null, "data-sign-date": date || null,
  "data-sign-post-item": post?.item, "data-sign-post-host": post?.list.host, "data-sign-post-seen-n": post?.list.seen.n,
  "data-sign-post-seen-h": post?.list.seen.h, "data-sign-post-prev": post && (post.list.mine ?? "") });

/**
 * The attributes for a record that needs no place in a list: a new event (`event-new`: in a group, its `host` and `group`,
 * and `to` where it goes), or a like or unlike of `item`, hosted by `host`.
 * @param {string} kind
 * @param {{ item?: string, host?: string, group?: string | number, to?: string }} [more]
 */
export const signPlain = (kind, { item, host, group, to } = {}) => attrs({
  "data-sign": kind, "data-sign-item": item, "data-sign-host": host, "data-sign-group": group, "data-sign-to": to });
