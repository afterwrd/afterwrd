// What notes from a friend's site (notes.js) and from a group's (groups/groupnotesin.js) do alike once they're checked:
// a post gone, and an event changed or called off. Each side checks its note first, and who may do what (a friend's
// own post; in a group, whoever added it, the owner, or an admin), in its own file; what follows is the same.
import { changeIsNew, forgetCopy } from "./copies.js";
import { eventWords, tellAboutEvent } from "./notices.js";
import { cleanEvent, eventChanged, hasDate } from "../posts/calendar.js";
import { movesAnswers } from "../posts/itemkinds.js";
import { isId, json } from "../base/util.js";

/**
 * What the owner's phones say of an event when they hide its details: invited by a friend; going, in a group. `gone`:
 * deleted, while it was still to come.
 */
const HIDDEN = {
  friend: { changed: "Changed an event you're invited to", cancelled: "Called off an event you were invited to", gone: "Called off an event you were invited to" },
  group: { changed: "Changed an event you're going to", cancelled: "Called off an event you're going to", gone: "Called off an event you were going to" },
};

/** What this site's owner answered to an event, as its copy here says. */
export const myAnswer = (copy, me) => (copy ? JSON.parse(String(copy.tally ?? "{}"))?.answers?.[me]?.answer ?? null : null);

/**
 * `src`'s site saying the owner here may no longer see its post `note.item` (deleted, or an invitation taken back): the
 * copy goes, and what Notifications said about it, quietly; or, for an event still to come that's been deleted
 * (`note.cancelled`), they're told it's off, unless they'd said no.
 * @param {{ env: Env, url: URL, work: any, me: { person: string } }} ctx @param {Source} src @param {any} note
 */
export async function receiveGone(ctx, src, note) {
  const { env, me } = ctx;
  const id = String(note.item ?? "");
  if (!isId(id)) return json({ error: "That didn't work." }, 400);
  const copy = await env.DB.prepare(`SELECT content, tally FROM copies WHERE id = ? AND ${src.column} = ?`).bind(id, src.id).first();
  await env.DB.batch(forgetCopy(env.DB, src, id, { notice: "delete" }));
  const was = copy && JSON.parse(String(copy.content));
  if (note.cancelled === true && was?.event && !was.event.cancelled && myAnswer(copy, me.person) !== "no") {
    await tellAboutEvent(env, ctx.url.origin, ctx.work, src, { kind: "cancelled", fp: `gone-${id}`, item: id, words: eventWords(was.event),
      said: "Called off", hidden: HIDDEN[src.kind].gone, url: src.kind === "friend" ? src.page : `/groups/${src.id}`, tag: `event-${src.tag}-${id}` });
  }
  return json({ ok: true }, 202);
}

/**
 * An event changed (its signed `change`) or called off (a `calloff`), checked, by someone its side lets: its copy here
 * (`copy`: content, tally) brought up to date, and, if it moved or is off and the owner here hasn't said no, they're
 * told. A repeating one stays one, with its dates called off as they were.
 * @param {{ env: Env, url: URL, work: any, me: { person: string } }} ctx @param {Source} src
 * @param {{ copy: any, got: any, entry: { taken: number, fp: string }, actor: string }} change
 */
export async function applyEventChange(ctx, src, { copy, got, entry, actor }) {
  const { env, me } = ctx;
  const id = got.record.item;
  const was = JSON.parse(String(copy.content));
  const calloff = got.record.kind === "calloff";
  const event = !was.event ? null : calloff ? { ...was.event, cancelled: true } : cleanEvent(got.content?.event, { repeats: Boolean(was.event.rrule) });
  if (!event || Boolean(event.rrule) !== Boolean(was.event.rrule)) return json({ error: "That isn't a change to an event." }, 400);
  // One the copy here is already past: an old change, still genuinely signed, mustn't undo a newer one.
  const seen = Number(got.record.seen?.n) || 0;
  if (!changeIsNew(was, { seen, cancelled: Boolean(event.cancelled) })) return json({ ok: true }, 202);
  const { cancelled_at: _at, skipped: _skipped, ...plain } = event;
  const cancelled = Boolean(event.cancelled) && !was.event.cancelled;
  const moved = eventChanged(was.event, plain);
  // (What an answer to it names, from now on: itemkinds.js workOut.)
  const version = cancelled || movesAnswers(was.event, plain) ? { version: entry.fp } : {};
  const now_ = { ...was, ...version, event_seen: seen, event: { ...plain, ...(event.cancelled ? { cancelled_at: was.event.cancelled_at ?? entry.taken } : {}),
    ...(plain.rrule && was.event.skipped?.length ? { skipped: was.event.skipped.filter((d) => hasDate(plain, d)) } : {}) },
    ...(!calloff && typeof got.content.text === "string" ? { text: got.content.text.slice(0, 5000) } : {}) };
  await env.DB.prepare(`UPDATE copies SET content = ?, changed_at = ? WHERE id = ? AND ${src.column} = ?`).bind(JSON.stringify(now_), entry.taken, id, src.id).run();
  if ((moved || cancelled) && myAnswer(copy, me.person) !== "no") {
    const kind = cancelled ? "cancelled" : "changed";
    await tellAboutEvent(env, ctx.url.origin, ctx.work, src, { kind, fp: entry.fp, item: id, actor, words: eventWords(now_.event),
      said: cancelled ? "Called off" : "Changed", hidden: HIDDEN[src.kind][kind], url: `${src.page}/${id}`, tag: `event-${src.tag}-${id}` });
  }
  return json({ ok: true }, 202);
}
