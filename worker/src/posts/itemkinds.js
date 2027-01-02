// Polls and events as signed items (docs/signed-conversations.md). The rules, used
// by the host before it takes a record (items.js recordOn) and when it works an item out again from its list
// (items.js refreshItem), and by readers counting a friend's poll again from its checked list:
//   - a poll is a post whose content has `poll: {options, multiple, closes_at}`. A `vote` ({choices: [n…]}, none takes
//     it back) names the poll's version (its item: nothing changes a poll). The owner's `end` stops voting, as does
//     its closing time (by the host's "taken at" time); comments carry on. Each person's newest fair vote counts.
//     Polls are public: everyone who can see one sees who chose what.
//   - an event is a post whose content is {type: "event", text, event: {title, starts_at, ends_at, all_day, time_zone,
//     place}}, for those invited (its record's `audience`). The owner's `change` ({event, text}) carries it as it now
//     is: a change of anything but the words moves its version, which answers name; `event.cancelled` calls it off.
//     An `answer` ({answer: going | maybe | no}) comes from a guest, while it's neither off nor over. In a group,
//     every member is a guest, and an admin may call it off (`calloff`).
//   - in a group, an event may repeat (its event's `rrule`). Each date has a list of its own (lists.js
//     dateList) holding its answers and its calling off (a `calloff` with `date`): dateTally works one out. A date
//     called off is in the event's `skipped` (worked out from those calloffs, wherever they're sent).
import { choicesMask } from "./polls.js";
import { ANSWERS, cleanEvent, dateOver, eventChanged, finishedAt, hasDate, ruleDates } from "./calendar.js";
import { MAX_COMMENT, MAX_POST_TEXT } from "../base/limits.js";
import { now } from "../base/util.js";

export const CHANGE_SECONDS = 300; // an event moved at most this often (guests are told each time)

/** What's wrong with a new event's details, or null. `repeats`: in a group, where events may repeat. */
export function eventTrouble(event, at, { repeats = false } = {}) {
  if (!cleanEvent(event, { repeats }) || event.cancelled) return "That event isn't as written.";
  if (finishedAt(event) <= at) return "That's already over: pick a time still to come.";
  return null;
}

/**
 * Whether a change to an event moves what answers were given to (its version): anything but its words and, for one
 * that repeats, its pattern alone (a date it still has is at the same time and place, so its answers stand).
 */
export const movesAnswers = (a, b) => eventChanged({ ...a, rrule: null }, { ...b, rrule: null });

/**
 * An item worked out from its list: `read` is its entries, each {e, r} (r: {record, content}, or null once gone), the
 * first its `item`. Returns what pages show beyond the words: {content (its event, as last changed), version, tally,
 * movedAt}. `guests`: an event's guests' person ids (the host's own list), whose answers alone count; readers pass
 * null, and count everyone's. A group's event may repeat; the calloffs of its dates (from their own lists, sent with
 * it to members' sites) mark those dates off (`skipped`).
 */
export function workOut(read, { id, author, guests = null }) {
  const first = read[0]?.r;
  let content = first?.content ?? {};
  let version = id;
  let movedAt = null;
  let endedAt = null;
  const votes = new Map();
  const answers = new Map();
  for (const { e, r } of read.slice(1)) {
    if (!r) continue;
    const { record, content: c } = r;
    if (record.kind === "change" && record.author === author && c?.event && content.type === "event") {
      // A repeating event stays one (only a group's repeat: their first record said so), and a one-off one.
      const event = cleanEvent(c.event, { repeats: Boolean(content.event?.rrule) });
      if (!event || Boolean(event.rrule) !== Boolean(content.event?.rrule)) continue;
      if (eventChanged(content.event, event)) movedAt = e.taken;
      if (movesAnswers(content.event, event) || Boolean(event.cancelled) !== Boolean(content.event.cancelled)) {
        version = e.fp;
        movedAt = e.taken;
      }
      content = { ...content, event: { ...event, ...(event.cancelled ? { cancelled_at: content.event.cancelled_at ?? e.taken } : {}),
        ...(content.event.skipped?.length ? { skipped: content.event.skipped } : {}) },
        ...(typeof c.text === "string" ? { text: c.text } : {}) };
    } else if (record.kind === "calloff" && record.date && record.about === id && content.event?.rrule) {
      // One date of a repeating event called off (from that date's list): the rest of it carries on.
      const skipped = content.event.skipped ?? [];
      if (!skipped.includes(record.date)) content = { ...content, event: { ...content.event, skipped: [...skipped, record.date].sort() } };
    } else if (record.kind === "calloff" && !record.date && record.about === id && content.type === "event" && !content.event?.cancelled) {
      // In a group (lists.js GroupRules): an admin calling off someone's event, as its writer's change would.
      version = e.fp;
      movedAt = e.taken;
      content = { ...content, event: { ...content.event, cancelled: true, cancelled_at: e.taken, called_off_by: record.author } };
    } else if (record.kind === "end" && record.author === author && content.poll) {
      endedAt ??= e.taken;
    } else if (record.kind === "vote" && content.poll && record.version === id && endedAt === null
      && (!content.poll.closes_at || e.taken < content.poll.closes_at)) {
      const mask = choicesMask(Array.isArray(c?.choices) ? c.choices : null, { options: JSON.stringify(content.poll.options), multiple: content.poll.multiple });
      if (mask === null) continue;
      if (mask) votes.set(record.author, mask);
      else votes.delete(record.author);
    } else if (record.kind === "answer" && !record.date && content.type === "event" && ANSWERS.includes(c?.answer) && (!guests || guests.includes(record.author))) {
      answers.set(record.author, { answer: c.answer, version: record.version, taken: e.taken });
    }
  }
  const tally = content.poll ? { votes: Object.fromEntries(votes), ended_at: endedAt }
    : content.type === "event" ? { answers: Object.fromEntries(answers) } : null;
  return { content, version, tally, movedAt };
}

/**
 * One date of a repeating event worked out from its own list (lists.js dateList): `read` is its entries, each {e, r} as
 * workOut has them. Returns {answers: {person: {answer, version, taken}}, off: {by, at} or null}: each person's newest
 * answer, and whether (and by whom) the date was called off.
 */
export function dateTally(read) {
  const answers = new Map();
  let off = null;
  for (const { e, r } of read) {
    if (!r) continue;
    if (r.record.kind === "answer" && ANSWERS.includes(r.content?.answer)) {
      answers.set(r.record.author, { answer: r.content.answer, version: r.record.version, taken: e.taken });
    } else if (r.record.kind === "calloff" && !off) off = { by: r.record.author, at: e.taken };
  }
  return { answers: Object.fromEntries(answers), off };
}

/**
 * A poll as pages show it (views/parts.js pollBlock), from its content's `poll` and its tally: each option with how
 * many chose it and who (names: person -> name), whether `viewer` did, and whether it's open.
 */
export function pollShown(poll, tally, { viewer = null, names = new Map(), me = null, known = null } = {}) {
  const votes = Object.entries(tally?.votes ?? {});
  const mine = votes.find(([p]) => p === viewer)?.[1] ?? 0;
  const ended = tally?.ended_at ?? null;
  const open = !ended && (!poll.closes_at || poll.closes_at > Date.now() / 1000);
  return {
    options: poll.options.map((name, i) => {
      const chose = votes.filter(([, mask]) => mask & (1 << i));
      return { name, count: chose.length, chosen: Boolean(mine & (1 << i)),
        voters: chose.map(([p]) => ({ name: p === me ? "You" : names.get(p) ?? "Someone", me: p === me })) };
    }),
    multiple: Boolean(poll.multiple), closes_at: poll.closes_at ?? null, closed_at: ended ?? (open ? null : poll.closes_at), open,
    voters: votes.length, answered: Boolean(mine),
    // How many of them the owner here knows (names.js: friends, and themselves), when that's been worked out.
    knownVoters: known ? votes.filter(([p]) => p === me || known.has(p)).length : null,
  };
}

/**
 * An event as pages show it (views/events.js eventBlock), from its content and tally: everyone invited sees who's going,
 * might go and can't (decision 15), and `viewer`'s own answer. An answer given before it last moved says so.
 */
export function eventShown(content, tally, { viewer = null, names = new Map(), me = null, version = null, invited = null, known = null } = {}) {
  const e = content.event;
  const lists = (answersOf) => {
    const answers = Object.entries(answersOf ?? {});
    const who = (answer) => answers.filter(([, a]) => a.answer === answer)
      .map(([p, a]) => ({ name: p === me ? "You" : names.get(p) ?? "Someone", me: p === me, earlier: Boolean(version && a.version !== version),
        ...(known && { known: p === me || known.has(p) }) }));
    return { going: who("going"), maybe: who("maybe"), cantGo: who("no"), answer: answers.find(([p]) => p === viewer)?.[1].answer ?? null };
  };
  // A repeating one (a group's): each date's answers on their own (calendar.js datesOf), and where each
  // date's list is up to, to sign an answer to it; its dates called off as signed (`skipped`).
  const repeating = e.rrule ? {
    rrule: e.rrule, skipped: Array.isArray(e.skipped) ? e.skipped.filter((d) => hasDate(e, d)) : [],
    dates: Object.entries(tally?.dates ?? {}).filter(([d]) => hasDate(e, d))
      .map(([date, t]) => ({ date, ...lists(t?.answers), list: t?.list ?? null })),
  } : {};
  return {
    title: e.title, starts_at: e.starts_at, ends_at: e.ends_at ?? null, all_day: e.all_day, time_zone: e.time_zone, place: e.place ?? null,
    cancelled_at: e.cancelled ? e.cancelled_at ?? 1 : null,
    ...(e.rrule ? { going: [], maybe: [], cantGo: [], answer: null } : lists(tally?.answers)), invited, ...repeating,
  };
}

// --- a record on an item, before it's taken: the checks a host makes, the same for the owner's items and a group's --

/**
 * Words that aren't text (a number, a list, an object), or null: never taken, in a post, comment or edit (security review
 * 2027-01 R4). No words at all is for each kind to judge.
 * @param {any} content
 */
export const notWords = (content) => (content?.text === undefined || typeof content.text === "string" ? null : "Those words aren't text.");

/**
 * What's wrong with a record's words (`text`, from its `content`) on item `id` (`now_`, its content as it is now), or null: a comment's
 * length, an edit's (up to `maxPost` for the post's own words), and a post with no photos left with no words (a poll,
 * its question). An event's words change with the event, not here.
 * @param {any} now_ @param {any} record @param {string} id @param {any} content @param {{ maxPost: number }} limits
 */
export function wordsRefused(now_, record, id, content, { maxPost }) {
  const odd = notWords(content);
  if (odd) return odd;
  const text = content?.text ?? "";
  if (record.kind === "comment" && (!text.trim() || text.length > MAX_COMMENT)) return `Comments need 1 to ${MAX_COMMENT} characters.`;
  if (record.kind === "edit" && text.length > (record.about === id ? maxPost : MAX_COMMENT)) return "That's too long.";
  // A post with no photos needs its words (a poll, its question); an event needn't have any.
  if (record.kind === "edit" && record.about === id && !text.trim() && now_.type !== "event" && (now_.poll || !now_.photos?.length)) {
    return now_.poll ? "A poll needs its question." : "A post with no photos needs words.";
  }
  return null;
}

// The list's refusals (lists.js) that read better said for a person who just tried.
const TAKE_SAID = { "Someone has replied since.": "Someone has replied since, so it can't be changed now.", "That's out of order.": "Something changed meanwhile. Try again." };

/** What to say when a list wouldn't take a record (listhost.js takeRecord's `refused`). @param {string} refused */
export const takeRefusalSaid = (refused) => TAKE_SAID[refused] ?? refused;

const MAX_DATES_OFF = 10; // dates of one repeating event called off a day, each telling those going that day

/**
 * What a vote, an answer, a poll's end, an event's change or (in a group) its calling off on `item` (its row, and
 * `content` as it is now) would do, checked before it's taken: {refused}, or what it means ({guests} for a change that
 * says who's invited now, {moved}, {cancelled}). Anything else: {}. `isGuest(person)`: whether they may answer (in a
 * group, any member; here, the event's guests). `invited(fp)`: a change's guests, as its record's audience
 * fingerprint says ({guests} or {refused}: items.js guestsFor). Reads nothing itself: what it needs is passed in.
 * @param {any} item @param {any} content @param {{ record: any, content: any }} got
 * @param {{ isGuest: (person: string) => Promise<unknown>, invited: (fp: string) => Promise<{ guests?: any[], refused?: string }> }} ask
 */
export async function kindPlan(item, content, { record, content: c }, { isGuest, invited }) {
  const tally = item.tally ? JSON.parse(String(item.tally)) : null;
  const at = now();
  if (record.kind === "vote" || record.kind === "end") {
    const poll = content.poll;
    if (!poll) return { refused: "That post doesn't have a poll." };
    if (tally?.ended_at || (poll.closes_at && poll.closes_at <= at)) return { refused: "That poll has closed." };
    if (record.kind === "end") return {};
    if (record.version !== item.version) return { refused: "That poll has changed. Try again." };
    const mask = choicesMask(Array.isArray(c?.choices) ? c.choices : null, { options: JSON.stringify(poll.options), multiple: poll.multiple });
    return mask === null ? { refused: poll.multiple ? "Those aren't options in this poll." : "Pick one of the options." } : {};
  }
  if (content.type !== "event") return record.kind === "answer" ? { refused: "That isn't an event." } : {};
  const e = content.event;
  // One date of a repeating event (a group's): answers are always to one date, and a calloff may be.
  const date = record.date ?? null;
  if (record.kind === "answer" || (record.kind === "calloff" && date)) {
    if (date && !e.rrule) return { refused: "That event doesn't repeat." };
    if (!date && e.rrule) return { refused: "This event repeats: say which date. (Your site may need updating.)" };
    if (date && !hasDate(e, date)) return { refused: "That isn't one of its dates." };
  }
  const day = date ? tally?.dates?.[date] ?? null : null;
  if (record.kind === "answer") {
    if (!ANSWERS.includes(c?.answer)) return { refused: "Answer going, maybe or no." };
    if (!(await isGuest(record.author))) return { refused: "That event isn't there any more." };
    if (e.cancelled) return { refused: "That event's been called off." };
    if (day?.off) return { refused: "That date's been called off." };
    if ((date ? dateOver(e, date) : finishedAt(e)) <= at) return { refused: "That event is over." };
    if (record.version !== item.version) return { refused: "That event has just changed. Have a look, then answer again." };
    return {};
  }
  if (record.kind === "calloff") {
    if (e.cancelled) return { refused: "That event's been called off." };
    if (date) {
      if (day?.off) return { refused: "That date's already been called off." };
      if (dateOver(e, date) <= at) return { refused: "That date is over." };
      // Each tells everyone going that day: a few a day at most.
      const today = Object.values(tally?.dates ?? {}).filter((d) => d?.off && d.off.at > at - 86400).length;
      if (today >= MAX_DATES_OFF) return { refused: `You can call off up to ${MAX_DATES_OFF} dates of an event a day. Try again tomorrow.` };
      return { date };
    }
    if (finishedAt(e) <= at) return { refused: "That event is over." };
    return { cancelled: true };
  }
  if (record.kind !== "change") return {};
  const event = cleanEvent(c?.event, { repeats: Boolean(e.rrule) });
  if (!event) return { refused: "That event isn't as written." };
  if (Boolean(event.rrule) !== Boolean(e.rrule)) {
    return { refused: e.rrule ? "An event can't stop repeating: call it off, and add it again if you like." : "An event can't start repeating: add one that repeats instead." };
  }
  if (typeof c.text === "string" && c.text.length > MAX_POST_TEXT) return { refused: `The words about it can be up to ${MAX_POST_TEXT} characters.` };
  if (e.cancelled) return { refused: "That event's been called off." };
  if (finishedAt(e) <= at) return { refused: "That event is over." };
  // A repeating one can't be moved to start on a day that's already over (its time of day can change, under way or not).
  if (event.rrule && ruleDates(event)[0] !== ruleDates(e)[0] && dateOver(event, ruleDates(event)[0]) < at) return { refused: "Its first date would already be over." };
  const moved = eventChanged(e, event);
  const cancelled = Boolean(event.cancelled);
  if (moved && finishedAt(event) <= at) return { refused: "That would be over already: pick a time still to come." };
  if (moved && tally?.moved_at && tally.moved_at > at - CHANGE_SECONDS) return { refused: "You've just changed this event. Try again in a few minutes." };
  let guests = null;
  if (record.audience) {
    const checked = await invited(record.audience.fp);
    if (checked.refused) return { refused: checked.refused };
    guests = checked.guests;
  }
  return { moved, cancelled, guests };
}
