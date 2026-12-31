// What a host tells a writer about their own records there (docs/signed-conversations.md, section 7 "Checking"): a
// person's site and a group's answer the same way (friendhost.js, groupposts.js, through hostroutes.js).
//   POST /_p/records/check   {points: [{fp, list}…]} -> {results: [{fp, state, marker?}…], delegations, people, roles}:
//                            what became of each of the caller's records here, from the host's index (authored) and one
//                            page row of the list each. state: there, deleted, removed (each with the signed `marker` that
//                            did it), gone (the post's been deleted, or the caller can't see it any more), or missing. A
//                            group's `roles` prove its admins who removed something (their join and the owner's role).
// and each `GET /_p/items?since` also gives `mine`: the caller's records taken there since (mineSince).
// The writer's side, which keeps what the owner sent and asks, is friends/sentchecks.js.
// (`/_p/check-*` and `/_p/checked` are the checks of a site's code: checks.js, friendchecks.js.)
import { delegationsFor, peopleFor } from "./listhost.js";
import { PAGE, parseListId } from "./lists.js";
import { recordOf } from "../../public/static/records.js";
import { isId, now } from "../base/util.js";

export const MAX_POINTS = 200; // in one check (section 9)
const MINE_OVERLAP = 600; // `mine` reaches this far back before `since`, so a record taken just before isn't missed

/**
 * The answer to `POST /_p/records/check` from `person` (the caller's owner): what became of each of their records
 * here. `mayRead(item)`: whether they may still see that item (a friend uninvited from an event may not). `rolesOf(people)`:
 * in a group, what shows those who removed something are admins (grouphost.js roleProofs).
 * @param {any} env @param {string} person @param {any} body
 * @param {{ host: string, mayRead?: (item: string) => Promise<boolean>, rolesOf?: (people: string[]) => Promise<Record<string, any>> }} options
 */
export async function answerCheck(env, person, body, { host, mayRead = async (_item) => true, rolesOf = async (_people) => ({}) }) {
  const db = env.DB;
  // More than a check may ask is refused, not cut short, so the asker never takes part of an answer for all of it.
  if (Array.isArray(body?.points) && body.points.length > MAX_POINTS) return { error: `At most ${MAX_POINTS} at a time.`, status: 413 };
  const points = (Array.isArray(body?.points) ? body.points : [])
    .filter((p) => isId(p?.fp) && typeof p.list === "string" && (isId(p.list) || parseListId(p.list)));
  if (!points.length) return { results: [], delegations: {}, people: {} };
  const [indexRows, listRows] = await db.batch([
    db.prepare("SELECT fp, author, list, n FROM authored WHERE fp IN (SELECT value FROM json_each(?))").bind(JSON.stringify(points.map((p) => p.fp))),
    db.prepare("SELECT id, deleted_at FROM lists WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify([...new Set(points.map((p) => p.list))])),
  ]);
  const index = new Map(indexRows.results.map((r) => [String(r.fp), r]));
  const lists = new Map(listRows.results.map((r) => [String(r.id), r]));
  // The page rows needed: each record's, and each marker's.
  const pages = new Map(); // "list\npage" -> entries
  const pageOf = async (list, n) => {
    const key = `${list}\n${Math.floor((n - 1) / PAGE)}`;
    if (!pages.has(key)) {
      const row = await db.prepare("SELECT entries FROM list_pages WHERE list = ? AND page = ?").bind(list, Math.floor((n - 1) / PAGE)).first();
      pages.set(key, row ? JSON.parse(String(row.entries)) : []);
    }
    return pages.get(key);
  };
  const results = [];
  const markers = [];
  for (const p of points) {
    const l = lists.get(p.list);
    const i = index.get(p.fp);
    const item = parseListId(p.list)?.item ?? p.list;
    if (!l) { results.push({ fp: p.fp, state: "missing" }); continue; }
    if (l.deleted_at || !(await mayRead(item))) { results.push({ fp: p.fp, state: "gone" }); continue; }
    // Not here, somewhere else, or someone else's: missing, as far as the caller's told.
    if (!i || String(i.list) !== p.list || (i.author !== null && String(i.author) !== person)) { results.push({ fp: p.fp, state: "missing" }); continue; }
    const entry = (await pageOf(p.list, Number(i.n))).find((e) => e.n === Number(i.n));
    if (!entry || entry.fp !== p.fp) { results.push({ fp: p.fp, state: "missing" }); continue; }
    if (entry.sent) { results.push({ fp: p.fp, state: i.author === null ? "missing" : "there" }); continue; }
    // Emptied: by the delete or removal its entry names.
    const by = Number.isSafeInteger(entry.by_n) ? (await pageOf(p.list, entry.by_n)).find((e) => e.n === entry.by_n && e.fp === entry.by) : null;
    const record = by?.sent ? recordOf(by.sent) : null;
    if (!record || (record.kind !== "delete" && record.kind !== "remove") || record.about !== p.fp) { results.push({ fp: p.fp, state: "missing" }); continue; }
    results.push({ fp: p.fp, state: record.kind === "delete" ? "deleted" : "removed", marker: { sent: by.sent, taken: by.taken } });
    markers.push(record);
  }
  const removers = [...new Set(markers.filter((r) => r.kind === "remove" && r.author !== host).map((r) => r.author))];
  const roles = removers.length ? await rolesOf(removers) : {};
  const roleKeys = Object.values(roles).flatMap((p) => [p.join, p.role]).map((x) => recordOf(x)?.key);
  return { results, delegations: await delegationsFor(db, [...markers.map((r) => r.key), ...roleKeys].filter(Boolean)),
    people: await peopleFor(db, [...new Set(markers.map((r) => r.author).filter((a) => a !== host))]), roles };
}

/** The caller's records taken here since `since` (this site's clock), for a pull's `mine` (T6). */
export async function mineSince(db, person, since) {
  const { results } = await db.prepare("SELECT fp, list, n, taken FROM authored WHERE author = ? AND taken >= ? ORDER BY taken LIMIT 200")
    .bind(person, Math.max(0, since - MINE_OVERLAP)).all();
  // Each as signed (not its words), from its list's page, with the delegations behind them: their site believes
  // nothing it can't check.
  const pages = new Map();
  const records = [];
  for (const r of results) {
    const where = `${r.list}:${Math.floor((Number(r.n) - 1) / PAGE)}`;
    if (!pages.has(where)) {
      const row = await db.prepare("SELECT entries FROM list_pages WHERE list = ? AND page = ?").bind(String(r.list), Math.floor((Number(r.n) - 1) / PAGE)).first();
      pages.set(where, row ? JSON.parse(String(row.entries)) : []);
    }
    const sent = pages.get(where).find((e) => e.fp === String(r.fp))?.sent;
    records.push({ fp: String(r.fp), list: String(r.list), taken: Number(r.taken), ...(sent && { sent: { record: sent.record, sig: sent.sig } }) });
  }
  const keys = records.map((r) => (r.sent ? recordOf(r.sent)?.key : null)).filter(Boolean);
  return { now: now(), records, delegations: await delegationsFor(db, keys) };
}
