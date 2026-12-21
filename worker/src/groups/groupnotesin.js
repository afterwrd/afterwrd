// Notes from a group the owner here is in (POST /_p/notes, a signed call from the group's site: groupjoin.js
// signedGroup), checked as a friend's are (copies/notes.js): a new post that mentions the owner or is for everyone
// (@here); a comment, with the group's receipt; a change to an event, or its calling off (the whole event, or one date
// of a repeating one); a post gone; something raised with the admins; and the group closed by its owner. What the
// owner here is told goes through copies/notices.js. The group's own site sends them: groupsite/groupnotes.js.
import { entryOnList } from "../signed/listentry.js";
import { isBlocked } from "../friends/blocks.js";
import { hasDate, onDate } from "../posts/calendar.js";
import { allowedFrom, countFrom, keepFrom, trimSource } from "../copies/copies.js";
import { identityState } from "../signed/identities.js";
import { dateList } from "../signed/lists.js";
import { checkRoles } from "../groupsite/memberrules.js";
import { signedRole } from "./groupjoin.js";
import { eventWords, keepNotice, photoTarget, snippet, tellAboutEvent, tellMention } from "../copies/notices.js";
import { applyEventChange, receiveGone } from "../copies/notesin.js";
import { pushAllowed, writerMayBuzz } from "../owner/buzz.js";
import { notifyLater } from "../owner/push.js";
import { actorName } from "../signed/names.js";
import { TAKEN_SQL } from "../friends/sentchecks.js";
import { DATE_RE, recordOf } from "../../public/static/records.js";
import { isId, json, now } from "../base/util.js";
import { isAdmin } from "../copies/predicates.js";
import { copyRules, learnPeople } from "./groupcopies.js";

const REPORT_NOTICES = 20; // a day from one group: things raised with its admins (reports.js)

/** Someone's name as a group's note says its members list has it: only when there's no better (memberNames). */
const groupSays = (note, person) => (typeof note.names?.[person] === "string" && note.names[person].trim() ? note.names[person].trim().slice(0, 100) : null);
/**
 * Who did something, as a group's note tells it: by their own signed name, else the one the group says, with "not your
 * friend …" when that looks like a friend's (names.js actorName), so a member can't pass as one in a notification.
 */
const noteActor = (env, note, person, signed = new Map()) => {
  const said = signed.get(person) ?? groupSays(note, person);
  return actorName(env.DB, person, { signed: said ? new Map([[person, said]]) : new Map() });
};

/**
 * What each kind of note from a group does (`kind` is the group's word: looked up in a Map, never a plain object).
 * @type {Map<string, (ctx: NoteContext, src: GroupSource, note: any) => Promise<Response>>}
 */
const GROUP_NOTES = new Map([["item", groupItem], ["gone", receiveGone], ["closed", groupClosed], ["report", groupReport],
  ["comment", groupEntry], ["change", groupEntry], ["calloff", groupEntry]]);

/**
 * A note from a group the owner's in (POST /_p/notes, a signed call from the group's site: groupjoin.js signedGroup),
 * checked as a friend's are (copies/notes.js): a new post that mentions the owner or is for everyone (@here); a
 * comment, with the group's receipt; a change to an event, or its calling off; a post gone; something raised with the
 * admins; or the group closed.
 * @param {NoteContext} ctx @param {GroupSource} src @param {any} note
 */
export async function receiveGroupNote(ctx, src, note) {
  const receive = GROUP_NOTES.get(String(note.kind));
  return receive ? receive(ctx, src, note) : json({ error: "That didn't work." }, 400);
}

/** A new post in the group: kept, and told of if it mentions the owner here, or is for everyone (@here). */
async function groupItem({ env, url, work, me }, src, note) {
  const group = src.row;
  // Within today's allowance of copies from this group (as a friend's: notes.js receiveItem): past it, the post comes
  // at the next pull instead.
  if (!(await allowedFrom(env.DB, src, 1))) return json({ ok: true }, 202);
  await learnPeople(env, note.people, note, group);
  const kept = await keepFrom(env, src, note.item, note.delegations, await copyRules(env, group, {}));
  if (!kept) return json({ error: "That isn't a post in this group." }, 400);
  await env.DB.batch([kept.statement, countFrom(env.DB, src, 1)]);
  await trimSource(env, src);
  const id = String(note.item.id);
  const author = kept.record.author;
  // Their own, or from someone the owner's blocked (kept, folded away on the group's page: blocks.js): nothing to tell.
  if (author === me.person || (await isBlocked(env.DB, author))) return json({ ok: true }, 202);
  const actor = await noteActor(env, note, author);
  const text = kept.content.text || (kept.content.photos.length ? "Shared photos." : "");
  if ((kept.record.mentions ?? []).includes(me.person)) {
    if (await keepNotice(env.DB, { kind: "mention", fp: id, group: src.id, item: id, target: id, actor, text, author })) {
      await tellMention(env, url.origin, work, { group: src.id, title: src.name, actor, text, url: `${src.page}/${id}`, tag: `mention-${src.tag}-${id}`, author });
    }
  } else if (note.here === true && kept.content.here) {
    // @here: on Notifications always; on the phone, only the first from this group in a day.
    const told = await env.DB.prepare("SELECT 1 FROM notices WHERE group_id = ? AND kind = 'here' AND created_at > ? LIMIT 1").bind(src.id, now() - 86400).first();
    if (await keepNotice(env.DB, { kind: "here", fp: id, group: src.id, item: id, target: id, actor, text, author }) && !told
      && (await pushAllowed(env.DB, "SELECT COUNT(*) AS n FROM notices WHERE group_id = ?1 AND kind IN ('mention', 'here') AND created_at > ?2", src.id, now()))
      && (await writerMayBuzz(env.DB, author))) {
      notifyLater(env, url.origin, work, { kind: "mention", title: src.name, text: `${actor} wrote to everyone: ${snippet(text)}`,
        hidden: "Wrote to everyone in a group", url: `${src.page}/${id}`, tag: `here-${src.tag}-${id}` });
    }
  }
  return json({ ok: true }, 202);
}

/**
 * Something raised with the admins (reports.js), for this site's owner as one of them: quietly in Notifications, and on
 * the phone too if it might be illegal (a few a day from one group at most). What it is, they see on Things to look at.
 * Only if they are one as the group's owner signed it, not on the group's word (its site could say anyone is).
 */
async function groupReport({ env, url, work }, src, note) {
  const group = src.row;
  if (typeof note.id !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(note.id) || !isAdmin(group) || (await signedRole(env, group)) === "member") {
    return json({ ok: true }, 202);
  }
  const illegal = note.illegal === true;
  const at = now();
  // A budget of their own (REPORT_NOTICES a day from a group), outside the one other notices share (notices.js), so
  // neither can crowd out the other; and of those that might be illegal, the phone hears of the first 3 a day, counted
  // in the same statement, so several at once can't all pass.
  const kept = await env.DB.prepare(`INSERT INTO notices (kind, fp, group_id, own, target, actor, text, created_at, item, about)
    SELECT 'report', ?1, ?2, 0, 'reports', ?3, ?4, ?5, 'reports', ?6
    WHERE (SELECT COUNT(*) FROM notices WHERE group_id = ?2 AND kind = 'report' AND created_at > ?5 - 86400) < ?7
    ON CONFLICT (kind, fp) DO NOTHING
    RETURNING id, (SELECT COUNT(*) FROM notices WHERE group_id = ?2 AND kind = 'report' AND about = 'illegal' AND created_at > ?5 - 86400) AS buzzed`)
    .bind(`report-${note.id}`, src.id, src.name, illegal ? "someone thinks something here might be illegal." : "someone has raised something with the admins.",
      at, illegal ? "illegal" : null, REPORT_NOTICES).first();
  if (kept && illegal && Number(kept.buzzed) <= 3) {
    notifyLater(env, url.origin, work, { title: src.name, text: "Someone thinks something here might be illegal. Have a look.",
      hidden: "Something to look at", url: `/groups/${src.id}/reports`, tag: `report-${src.tag}-${note.id}` });
  }
  return json({ ok: true }, 202);
}

/**
 * A comment in the group, a change to an event, or its calling off (the whole event, or one date of a repeating one),
 * with the group's receipt for it.
 */
async function groupEntry(ctx, src, note) {
  const { env, url, work, me } = ctx;
  const group = src.row;
  const host = src.host;
  const { entry, receipt } = note;
  const item = String(note.item ?? "");
  // One date of a repeating event called off: on that date's own list, where it may be the first entry.
  const date = note.kind === "calloff" && note.date !== undefined ? note.date : null;
  if (date !== null && (typeof date !== "string" || !DATE_RE.test(date))) return json({ error: "That didn't work." }, 400);
  const list = date ? dateList(item, date) : item;
  if (!isId(item)) return json({ error: "That didn't work." }, 400);
  // The group took it at that point, and it's signed by its writer (listentry.js).
  const on = await entryOnList(env, { host, list, entry, receipt, delegations: note.delegations, first: date ? 1 : 2,
    learn: () => learnPeople(env, note.people, note, group) });
  if ("error" in on) return json({ error: on.error }, 400);
  const { got, learnt: signed } = on;
  if (got.record.kind !== note.kind || got.record.host !== host || got.record.item !== item || (got.record.date ?? null) !== date) {
    return json({ error: "That doesn't check." }, 400);
  }
  const author = got.record.author;
  if (author === me.person) return json({ ok: true }, 202);
  if (note.kind === "comment" && (await isBlocked(env.DB, author))) return json({ ok: true }, 202); // blocks.js
  const actor = await noteActor(env, note, author, signed);
  if (note.kind === "comment") {
    const { photo, target } = photoTarget(note.photo, item);
    const mentioned = (got.record.mentions ?? []).includes(me.person);
    const copy = await env.DB.prepare("SELECT author FROM copies WHERE id = ? AND group_id = ?").bind(photo ? photo.post : item, src.id).first();
    const own = copy && String(copy.author) === me.person ? 1 : 0;
    const there = !mentioned && !own && (await env.DB.prepare(`SELECT 1 FROM sent WHERE item = ? AND kind = 'comment' AND ${TAKEN_SQL} LIMIT 1`).bind(item).first());
    if (!mentioned && !own && !there) return json({ ok: true }, 202);
    const text = got.content?.text ?? "";
    const kept = await keepNotice(env.DB, { kind: mentioned ? "mention" : "comment", fp: entry.fp, group: src.id, own, item, target, actor, text, author });
    if (kept && mentioned) {
      await tellMention(env, url.origin, work, { group: src.id, title: src.name, actor, text, comment: true, url: `${src.page}/${target}`,
        tag: `mention-${src.tag}-${target}`, author });
    }
    return json({ ok: true }, 202);
  }
  // An event changed by whoever added it, or called off by an admin.
  const copy = await env.DB.prepare("SELECT author, content, tally FROM copies WHERE id = ? AND group_id = ?").bind(item, src.id).first();
  if (!copy) return json({ ok: true }, 202);
  const was = JSON.parse(String(copy.content));
  if (!was.event) return json({ error: "That isn't a change to an event." }, 400);
  // Called off only by whoever added it, the group's owner, or an admin (as the owner's signed roles say: not the owner's
  // own event). Otherwise it isn't applied here, and the next pull, which checks the whole post, settles it.
  if (note.kind === "calloff") {
    const owner = (await identityState(env, host))?.current.owner ?? null;
    const writer = String(copy.author);
    const may = author === writer || author === owner
      || (owner && writer !== owner && (await checkRoles(env, group, String(owner), note.roles, note.delegations)).has(author));
    if (!may) return json({ ok: true }, 202);
  }
  if (date) return dateCalledOff(ctx, src, { copy, was, item, date, entry, actor });
  if (note.kind === "change" && author !== String(copy.author)) return json({ error: "That isn't theirs to change." }, 400);
  return applyEventChange(ctx, src, { copy, got, entry, actor });
}

/**
 * The group's owner closed it (groupsite/groups.js): their `close` on its members list, with the group's receipt for
 * it, checked. The group's marked closed here (it goes 30 days after), and the owner told on Notifications.
 */
async function groupClosed({ env, me }, src, note) {
  const host = src.host;
  const { entry } = note;
  // The group took it at that point on its members list, and it's signed (listentry.js).
  const on = await entryOnList(env, { host, list: host, entry, receipt: note.receipt, delegations: note.delegations, first: 1, withOwner: true,
    learn: () => learnPeople(env, note.people, note, src.row) });
  if ("error" in on) return json({ error: on.error }, 400);
  const { got, state, learnt: signed } = on;
  // Only the group's owner closes it.
  if (got.record.kind !== "close" || got.record.host !== host || got.record.item !== host || got.record.author !== String(state.current.owner)) {
    return json({ error: "That doesn't check." }, 400);
  }
  const marked = await env.DB.prepare("UPDATE groups SET closed_at = ?, closed_by = ? WHERE id = ? AND (closed_by IS NULL OR closed_by != ?)")
    .bind(entry.taken, entry.fp, src.id, entry.fp).run();
  if (marked.meta.changes && got.record.author !== me.person) {
    const actor = await noteActor(env, note, got.record.author, signed);
    await keepNotice(env.DB, { kind: "closed", fp: entry.fp, group: src.id, item: host, target: "", actor, text: src.name });
  }
  return json({ ok: true }, 202);
}

/**
 * One date of a repeating event called off (the note checked by groupEntry): the copy here marks it off, and the owner
 * is told if they'd said they were going that day, or might.
 */
async function dateCalledOff({ env, url, work, me }, src, { copy, was, item, date, entry, actor }) {
  if (!was.event.rrule || !hasDate(was.event, date)) return json({ error: "That isn't one of its dates." }, 400);
  const skipped = [...new Set([...(was.event.skipped ?? []), date])].sort();
  const tally = JSON.parse(String(copy.tally ?? "null"));
  const mine = tally?.dates?.[date]?.answers?.[me.person]?.answer ?? null;
  if (tally?.dates?.[date]) tally.dates[date].off = { by: recordOf(entry.sent)?.author, at: entry.taken };
  await env.DB.prepare("UPDATE copies SET content = ?, tally = ?, changed_at = ? WHERE id = ? AND group_id = ?")
    .bind(JSON.stringify({ ...was, event: { ...was.event, skipped } }), tally ? JSON.stringify(tally) : null, entry.taken, item, src.id).run();
  if (mine === "going" || mine === "maybe") {
    await tellAboutEvent(env, url.origin, work, src, { kind: "cancelled", fp: entry.fp, item, target: `${item}?date=${date}`, actor,
      words: eventWords({ ...onDate(was.event, date), rrule: null }), said: "Called off", hidden: "Called off a date you were going to",
      url: `${src.page}/${item}?date=${date}`, tag: `event-${src.tag}-${item}-${date}` });
  }
  return json({ ok: true }, 202);
}
