// What a group's site says about itself and its members, read as untrusted data: each field checked and cut to size,
// anything that makes no sense refused as the group's fault (unexpected), never kept as it came. Pure functions: the
// calls that fetch it are membership.js's and groupjoin.js's.
import { MAX_GROUP_LABELS, readLabels } from "../../public/static/labels.js";
import { groupId } from "../../public/static/activity.js";
import { ALBUM_RE, MAX_ALBUM_TITLE, MAX_ALBUMS, MAX_GROUP_PHOTOS, MAX_PINNED } from "../base/limits.js";
import { callError, siteOrigin } from "../signed/sites.js";
import { cleanName, idOrNull, isId } from "../base/util.js";

// People kept from a group's list of them (its members, or those to mention): what it sends is only trusted so far.
// Well above any group's cap (groups.js maxMembers): cut short, admins couldn't see or let in anyone past the end.
const MAX_LISTED = 5000;
const ROLES = ["owner", "admin", "member"];

// What another site sent that makes no sense is its fault, not ours: told to the owner, and not logged as ours (isSaid).
export const unexpected = () => callError("Their site sent something unexpected.", 502);

// Text no longer than `max`, or null.
export const text = (v, max) => (typeof v === "string" && v.length <= max ? v : null);
const count = (n) => (Number.isSafeInteger(n) && n > 0 ? n : null);
const seconds = (iso) => { const t = typeof iso === "string" ? Date.parse(iso) : NaN; return Number.isFinite(t) ? Math.floor(t / 1000) : null; };

/** Someone, as a group names them: a name, and the site they're from (if it's a proper site address). */
function person(p, env) {
  const name = text(p?.name, 100)?.trim() || null;
  const from = typeof p?.id === "string" ? siteOrigin(p.id.replace(/\/$/, ""), env) : null;
  return { name, from };
}

/** The group itself, from the context of what its site sends; it must be the group asked for. */
export function parseGroup(g, site, n, env) {
  if (g?.type !== "Group" || g.id !== groupId(site, n)) throw unexpected();
  const waiting = g["afterwrd:waiting"];
  const owner = person(g.attributedTo, env);
  const people = (Array.isArray(g["afterwrd:people"]) ? g["afterwrd:people"].slice(0, MAX_LISTED) : [])
    .map((p) => ({ ...person(p, env), person: idOrNull(p?.["afterwrd:person"]) }))
    .filter((p) => p.name && p.from).map((p) => ({ name: p.name, origin: p.from, ...(p.person && { person: p.person }) }));
  return {
    name: text(g.name, 300)?.trim() || "A group", about: text(g.about ?? g.summary, 2000), rules: text(g["afterwrd:rules"], 2000),
    // Who its owner is among `people` (their identity): the one admins may not remove things of (views/items.js).
    owner: owner.name, ownerPerson: people.find((p) => p.origin === owner.from)?.person ?? null, members: count(g["afterwrd:members"]) ?? 1,
    role: ROLES.includes(g["afterwrd:role"]) ? g["afterwrd:role"] : "member",
    waiting: Number.isSafeInteger(waiting) && waiting >= 0 ? waiting : 0,
    // @mentions: its members, to pick from, and whether the owner here may use @here, and anyone may.
    people,
    // The labels members may put on posts there (public/static/labels.js), as its admins set them.
    labels: readLabels(Array.isArray(g["afterwrd:labels"]) ? g["afterwrd:labels"] : [], MAX_GROUP_LABELS) ?? [],
    mayHere: g["afterwrd:mayHere"] === true,
    // Posts its admins have pinned to the top of its page, newest pin first: the group's word, each post checked as it's shown.
    pinned: [...new Set((Array.isArray(g["afterwrd:pinned"]) ? g["afterwrd:pinned"] : []).filter(isId))].slice(0, MAX_PINNED),
    hereAnyone: g["afterwrd:hereAnyone"] === true,
    // Its albums (section 10.16), newest first: the group's word, like its name.
    albums: (Array.isArray(g["afterwrd:albums"]) ? g["afterwrd:albums"].slice(0, MAX_ALBUMS) : [])
      .filter((a) => text(a?.id, 16) && ALBUM_RE.test(a.id) && text(a?.name, MAX_ALBUM_TITLE)?.trim())
      .map((a) => ({ id: a.id, name: a.name.trim(), by: idOrNull(a["afterwrd:by"]) })),
    // How many photos a post there may have, as the group says (never more than this site allows).
    maxPhotos: Number.isSafeInteger(g["afterwrd:maxPhotos"]) && g["afterwrd:maxPhotos"] >= 1 ? Math.min(g["afterwrd:maxPhotos"], MAX_GROUP_PHOTOS) : MAX_GROUP_PHOTOS,
    // Closed by its owner: the fingerprint of their signed `close`, as the group says. Only the close itself, checked,
    // closes it here (groupcopies.js groupClosed; membersAgain): never the group's word.
    closedBy: idOrNull(g["afterwrd:close"]),
  };
}

/** Who's in a group; for an admin, with requests to join and the numbers to act on everyone by. */
export function parseGroupMembers(data, site, n, env) {
  const items = Array.isArray(data?.items) ? data.items.slice(0, MAX_LISTED) : [];
  return {
    group: parseGroup(data?.context, site, n, env),
    members: items.map((m) => ({
      ...person(m, env), role: ROLES.includes(m?.["afterwrd:role"]) ? m["afterwrd:role"] : "member",
      id: Number.isSafeInteger(m?.["afterwrd:member"]) ? m["afterwrd:member"] : null, waiting: m?.["afterwrd:waiting"] === true,
      // Who they are, and their join: what a signed decision about them names.
      person: idOrNull(m?.["afterwrd:person"]),
      join: idOrNull(m?.["afterwrd:join"]),
    })).filter((m) => m.name),
    // For admins: who's been removed, and can't ask again until an admin lets them (docs/safety-plan.md 3.4).
    removed: (Array.isArray(data?.["afterwrd:removed"]) ? data["afterwrd:removed"].slice(0, 200) : [])
      .filter((r) => isId(r?.["afterwrd:person"]))
      .map((r) => ({ person: r["afterwrd:person"], name: cleanName(r.name), at: seconds(r["afterwrd:removedAt"]) })),
  };
}

/**
 * Names for a group's members as its members list gives them (`people`: parseGroup's, with who they are),
 * for anyone whose own signed name, or a friend's name here, this site doesn't have.
 */
export const namesListed = (people) => new Map((Array.isArray(people) ? people : []).filter((p) => p?.person && p.name).map((p) => [String(p.person), String(p.name)]));
