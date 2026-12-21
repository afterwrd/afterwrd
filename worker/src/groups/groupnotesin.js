// Notes from a group the owner here is in (POST /_p/notes, a signed call from the group's site: groupjoin.js
// signedGroup), checked as a friend's are (copies/notes.js): a new post that mentions the owner or is for everyone
// (@here); a comment, with the group's receipt; a change to an event, or its calling off (the whole event, or one date
// of a repeating one); a post gone; something raised with the admins; and the group closed by its owner. What the
// owner here is told goes through copies/notices.js. The group's own site sends them: groupsite/groupnotes.js.
import { isBlocked } from "../friends/blocks.js";
import { cleanEvent, eventChanged, hasDate, onDate } from "../posts/calendar.js";
import { allowedFrom, countFrom, forgetCopy, keepFrom, trimSource } from "../copies/copies.js";
import { identityState, lookupsWith } from "../signed/identities.js";
import { checkHead, dateList, headOf } from "../signed/lists.js";
import { checkRoles } from "../groupsite/memberrules.js";
import { signedRole } from "./groupjoin.js";
import { eventWords, keepNotice, snippet, tellMention } from "../copies/notices.js";
import { eventsMayBuzz, pushAllowed, writerMayBuzz } from "../owner/buzz.js";
import { notifyLater } from "../owner/push.js";
import { actorName } from "../signed/names.js";
import { TAKEN_SQL } from "../friends/sentchecks.js";
import { checkRecord } from "../signed/recordcheck.js";
import { DATE_RE, recordOf } from "../../public/static/records.js";
import { isId, json, now } from "../base/util.js";
import { isAdmin } from "../copies/predicates.js";
import { groupSource } from "../copies/sources.js";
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

/** What this site's owner answered to a group's event, as its copy here says. */
const myAnswer = (copy, me) => (copy ? JSON.parse(String(copy.tally ?? "{}"))?.answers?.[me]?.answer ?? null : null);

/**
 * A note from a group the owner's in (POST /_p/notes, a signed call from the group's site: groupjoin.js signedGroup),
 * checked as a friend's are (notes.js): a new post that mentions the owner or is for everyone (@here); a comment, with
 * the group's receipt; a change to an event, or its calling off; or a post gone.
 */
export async function receiveGroupNote(env, url, work, group, me, note) {
  const host = String(group.identity);
  const g = Number(group.id);
  const link = (target) => `/groups/${g}/posts/${target}`;
  if (note.kind === "item") {
    // Within today's allowance of copies from this group (as a friend's: notes.js receiveItem): past it, the post comes
    // at the next pull instead.
    const src = groupSource(group);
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
      if (await keepNotice(env.DB, { kind: "mention", fp: id, group: g, item: id, target: id, actor, text, author })) {
        await tellMention(env, url.origin, work, { group: g, title: String(group.name), actor, text, url: link(id), tag: `mention-g${g}-${id}`, author });
      }
    } else if (note.here === true && kept.content.here) {
      // @here: on Notifications always; on the phone, only the first from this group in a day.
      const told = await env.DB.prepare("SELECT 1 FROM notices WHERE group_id = ? AND kind = 'here' AND created_at > ? LIMIT 1").bind(g, now() - 86400).first();
      if (await keepNotice(env.DB, { kind: "here", fp: id, group: g, item: id, target: id, actor, text, author }) && !told
        && (await pushAllowed(env.DB, "SELECT COUNT(*) AS n FROM notices WHERE group_id = ?1 AND kind IN ('mention', 'here') AND created_at > ?2", g, now()))
        && (await writerMayBuzz(env.DB, author))) {
        notifyLater(env, url.origin, work, { kind: "mention", title: String(group.name), text: `${actor} wrote to everyone: ${snippet(text)}`,
          hidden: "Wrote to everyone in a group", url: link(id), tag: `here-g${g}-${id}` });
      }
    }
    return json({ ok: true }, 202);
  }
  if (note.kind === "gone") {
    const id = String(note.item ?? "");
    if (!isId(id)) return json({ error: "That didn't work." }, 400);
    const copy = await env.DB.prepare("SELECT content, tally FROM copies WHERE id = ? AND group_id = ?").bind(id, g).first();
    await env.DB.batch(forgetCopy(env.DB, groupSource(group), id, { notice: "delete" }));
    const was = copy && JSON.parse(String(copy.content));
    if (note.cancelled === true && was?.event && !was.event.cancelled && myAnswer(copy, me.person) !== "no") {
      const words = eventWords(was.event);
      if (await keepNotice(env.DB, { kind: "cancelled", fp: `gone-${id}`, group: g, item: id, target: id, actor: String(group.name), text: words })
        && await eventsMayBuzz(env.DB, { group: g })) {
        notifyLater(env, url.origin, work, { title: String(group.name), text: `Called off: ${words}`, hidden: "Called off an event you were going to",
          url: `/groups/${g}`, tag: `event-g${g}-${id}` });
      }
    }
    return json({ ok: true }, 202);
  }
  if (note.kind === "closed") return groupClosed(env, url, group, me, note);
  // Something raised with the admins (reports.js), for this site's owner as one of them: quietly in Notifications, and on
  // the phone too if it might be illegal (a few a day from one group at most). What it is, they see on Things to look at.
  // Only if they are one as the group's owner signed it, not on the group's word (its site could say anyone is).
  if (note.kind === "report") {
    if (typeof note.id !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(note.id) || !isAdmin(group) || (await signedRole(env, group)) === "member") {
      return json({ ok: true }, 202);
    }
    const illegal = note.illegal === true;
    const at = now();
    // A budget of their own (REPORT_NOTICES a day from a group), outside the one other notices share (notes.js), so
    // neither can crowd out the other; and of those that might be illegal, the phone hears of the first 3 a day,
    // counted in the same statement, so several at once can't all pass.
    const kept = await env.DB.prepare(`INSERT INTO notices (kind, fp, group_id, own, target, actor, text, created_at, item, about)
      SELECT 'report', ?1, ?2, 0, 'reports', ?3, ?4, ?5, 'reports', ?6
      WHERE (SELECT COUNT(*) FROM notices WHERE group_id = ?2 AND kind = 'report' AND created_at > ?5 - 86400) < ?7
      ON CONFLICT (kind, fp) DO NOTHING
      RETURNING id, (SELECT COUNT(*) FROM notices WHERE group_id = ?2 AND kind = 'report' AND about = 'illegal' AND created_at > ?5 - 86400) AS buzzed`)
      .bind(`report-${note.id}`, g, String(group.name), illegal ? "someone thinks something here might be illegal." : "someone has raised something with the admins.",
        at, illegal ? "illegal" : null, REPORT_NOTICES).first();
    if (kept && illegal && Number(kept.buzzed) <= 3) {
      notifyLater(env, url.origin, work, { title: String(group.name), text: "Someone thinks something here might be illegal. Have a look.",
        hidden: "Something to look at", url: `/groups/${g}/reports`, tag: `report-g${g}-${note.id}` });
    }
    return json({ ok: true }, 202);
  }
  if (!["comment", "change", "calloff"].includes(note.kind)) return json({ error: "That didn't work." }, 400);
  const { entry, receipt } = note;
  const item = String(note.item ?? "");
  // One date of a repeating event called off: on that date's own list, where it may be the first entry.
  const date = note.kind === "calloff" && note.date !== undefined ? note.date : null;
  if (date !== null && (typeof date !== "string" || !DATE_RE.test(date))) return json({ error: "That didn't work." }, 400);
  const list = date ? dateList(item, date) : item;
  if (!isId(item) || !Number.isSafeInteger(entry?.n) || entry.n < (date ? 1 : 2) || !Number.isSafeInteger(entry.taken)
    || !isId(entry.fp) || typeof entry.prev !== "string") return json({ error: "That didn't work." }, 400);
  // The group took it at that point: the head worked out again, and signed by the group.
  const state = await identityState(env, host);
  if (!state) return json({ error: "The group's identity couldn't be checked." }, 400);
  const head = await headOf({ host, list, prev: entry.prev, n: entry.n, fp: entry.fp, taken: entry.taken });
  const took = await checkHead(receipt, { hostingKey: state.current.hosting, host, list });
  if (!took || took.n !== entry.n || took.head !== head) return json({ error: "That receipt doesn't check." }, 400);
  const signed = await learnPeople(env, note.people, note, group);
  const got = await checkRecord(entry.sent, { ...lookupsWith(env, note.delegations), at: entry.taken });
  if (!got || got.fp !== entry.fp || got.record.kind !== note.kind || got.record.host !== host || got.record.item !== item
    || (got.record.date ?? null) !== date) {
    return json({ error: "That doesn't check." }, 400);
  }
  const author = got.record.author;
  if (author === me.person) return json({ ok: true }, 202);
  if (note.kind === "comment" && (await isBlocked(env.DB, author))) return json({ ok: true }, 202); // blocks.js
  const actor = await noteActor(env, note, author, signed);
  const photo = note.photo && isId(note.photo.post) && Number.isSafeInteger(note.photo.index) && note.photo.index >= 1 && note.photo.index <= 20 ? note.photo : null;
  const target = photo ? `${photo.post}/photos/${photo.index}` : item;
  if (note.kind === "comment") {
    const mentioned = (got.record.mentions ?? []).includes(me.person);
    const copy = await env.DB.prepare("SELECT author FROM copies WHERE id = ? AND group_id = ?").bind(photo ? photo.post : item, g).first();
    const own = copy && String(copy.author) === me.person ? 1 : 0;
    const there = !mentioned && !own && (await env.DB.prepare(`SELECT 1 FROM sent WHERE item = ? AND kind = 'comment' AND ${TAKEN_SQL} LIMIT 1`).bind(item).first());
    if (!mentioned && !own && !there) return json({ ok: true }, 202);
    const text = got.content?.text ?? "";
    const kept = await keepNotice(env.DB, { kind: mentioned ? "mention" : "comment", fp: entry.fp, group: g, own, item, target, actor, text, author });
    if (kept && mentioned) {
      await tellMention(env, url.origin, work, { group: g, title: String(group.name), actor, text, comment: true, url: link(target), tag: `mention-g${g}-${target}`, author });
    }
    return json({ ok: true }, 202);
  }
  // An event changed by whoever added it, or called off by an admin: the copy here brought up to date, and the owner
  // told, if it moved or is off and they hadn't said no.
  const copy = await env.DB.prepare("SELECT author, content, tally FROM copies WHERE id = ? AND group_id = ?").bind(item, g).first();
  if (!copy) return json({ ok: true }, 202);
  const was = JSON.parse(String(copy.content));
  if (!was.event) return json({ error: "That isn't a change to an event." }, 400);
  // Called off only by whoever added it, the group's owner, or an admin (as the owner's signed roles say: not the owner's
  // own event). Otherwise it isn't applied here, and the next pull, which checks the whole post, settles it.
  if (note.kind === "calloff") {
    const owner = (await identityState(env, String(group.identity)))?.current.owner ?? null;
    const writer = String(copy.author);
    const may = author === writer || author === owner
      || (owner && writer !== owner && (await checkRoles(env, group, String(owner), note.roles, note.delegations)).has(author));
    if (!may) return json({ ok: true }, 202);
  }
  if (date) return dateCalledOff(env, url, work, { group, me, copy, was, item, date, entry, actor });
  if (note.kind === "change" && author !== String(copy.author)) return json({ error: "That isn't theirs to change." }, 400);
  // A repeating one stays one, with its dates called off as they were.
  const event = note.kind === "calloff" ? { ...was.event, cancelled: true } : cleanEvent(got.content?.event, { repeats: Boolean(was.event.rrule) });
  if (!event || Boolean(event.rrule) !== Boolean(was.event.rrule)) return json({ error: "That isn't a change to an event." }, 400);
  const { cancelled_at: _, skipped: __, ...plain } = event;
  void _; void __;
  const cancelled = Boolean(event.cancelled) && !was.event.cancelled;
  const moved = eventChanged(was.event, plain);
  const now_ = { ...was, event: { ...plain, ...(event.cancelled ? { cancelled_at: was.event.cancelled_at ?? entry.taken } : {}),
    ...(plain.rrule && was.event.skipped?.length ? { skipped: was.event.skipped.filter((d) => hasDate(plain, d)) } : {}) },
    ...(note.kind === "change" && typeof got.content.text === "string" ? { text: got.content.text.slice(0, 5000) } : {}) };
  await env.DB.prepare("UPDATE copies SET content = ?, changed_at = ? WHERE id = ? AND group_id = ?").bind(JSON.stringify(now_), entry.taken, item, g).run();
  if ((moved || cancelled) && myAnswer(copy, me.person) !== "no") {
    const kind = cancelled ? "cancelled" : "changed";
    const words = eventWords(now_.event);
    if (await keepNotice(env.DB, { kind, fp: entry.fp, group: g, item, target: item, actor, text: words })
      && await eventsMayBuzz(env.DB, { group: g })) {
      notifyLater(env, url.origin, work, { title: String(group.name), text: `${cancelled ? "Called off" : "Changed"}: ${words}`,
        hidden: cancelled ? "Called off an event you're going to" : "Changed an event you're going to", url: link(item), tag: `event-g${g}-${item}` });
    }
  }
  return json({ ok: true }, 202);
}

/**
 * The group's owner closed it (groups.js): their `close` on its members list, with the group's receipt for
 * it, checked. The group's marked closed here (it goes 30 days after), and the owner told on Notifications.
 */
async function groupClosed(env, url, group, me, note) {
  const host = String(group.identity);
  const { entry, receipt } = note;
  if (!Number.isSafeInteger(entry?.n) || entry.n < 1 || !Number.isSafeInteger(entry.taken) || !isId(entry.fp) || typeof entry.prev !== "string") {
    return json({ error: "That didn't work." }, 400);
  }
  const state = await identityState(env, host);
  if (!state?.current.owner) return json({ error: "The group's identity couldn't be checked." }, 400);
  const head = await headOf({ host, list: host, prev: entry.prev, n: entry.n, fp: entry.fp, taken: entry.taken });
  const took = await checkHead(receipt, { hostingKey: state.current.hosting, host, list: host });
  if (!took || took.n !== entry.n || took.head !== head) return json({ error: "That receipt doesn't check." }, 400);
  const signed = await learnPeople(env, note.people, note, group);
  const got = await checkRecord(entry.sent, { ...lookupsWith(env, note.delegations), at: entry.taken });
  // Only the group's owner closes it.
  if (!got || got.fp !== entry.fp || got.record.kind !== "close" || got.record.host !== host || got.record.item !== host
    || got.record.author !== String(state.current.owner)) return json({ error: "That doesn't check." }, 400);
  const g = Number(group.id);
  const marked = await env.DB.prepare("UPDATE groups SET closed_at = ?, closed_by = ? WHERE id = ? AND (closed_by IS NULL OR closed_by != ?)")
    .bind(entry.taken, entry.fp, g, entry.fp).run();
  if (marked.meta.changes && got.record.author !== me.person) {
    const actor = await noteActor(env, note, got.record.author, signed);
    await keepNotice(env.DB, { kind: "closed", fp: entry.fp, group: g, item: host, target: "", actor, text: String(group.name) });
  }
  return json({ ok: true }, 202);
}

/**
 * One date of a repeating event called off (the note checked by receiveGroupNote): the copy here marks it
 * off, and the owner is told if they'd said they were going that day, or might.
 */
async function dateCalledOff(env, url, work, { group, me, copy, was, item, date, entry, actor }) {
  const g = Number(group.id);
  if (!was.event.rrule || !hasDate(was.event, date)) return json({ error: "That isn't one of its dates." }, 400);
  const skipped = [...new Set([...(was.event.skipped ?? []), date])].sort();
  const tally = JSON.parse(String(copy.tally ?? "null"));
  const mine = tally?.dates?.[date]?.answers?.[me.person]?.answer ?? null;
  if (tally?.dates?.[date]) tally.dates[date].off = { by: recordOf(entry.sent)?.author, at: entry.taken };
  await env.DB.prepare("UPDATE copies SET content = ?, tally = ?, changed_at = ? WHERE id = ? AND group_id = ?")
    .bind(JSON.stringify({ ...was, event: { ...was.event, skipped } }), tally ? JSON.stringify(tally) : null, entry.taken, item, g).run();
  if (mine === "going" || mine === "maybe") {
    const words = eventWords({ ...onDate(was.event, date), rrule: null });
    if (await keepNotice(env.DB, { kind: "cancelled", fp: entry.fp, group: g, item, target: `${item}?date=${date}`, actor, text: words })
      && await eventsMayBuzz(env.DB, { group: g })) {
      notifyLater(env, url.origin, work, { title: String(group.name), text: `Called off: ${words}`, hidden: "Called off a date you were going to",
        url: `/groups/${g}/posts/${item}?date=${date}`, tag: `event-g${g}-${item}-${date}` });
    }
  }
  return json({ ok: true }, 202);
}
