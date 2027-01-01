// Polls: a post that asks a question (its words) with 2 to 10 options, signed like any post (pollTrouble checks one, and
// itemkinds.js uses choicesMask here). Answers notify no one. A poll closes when its writer closes it, or by itself at the time they picked.
import { now } from "../base/util.js";

export const MAX_OPTIONS = 10;
export const MAX_OPTION = 100;
const LONGEST = 366 * 86400; // a closing time can be up to a year away

const clean = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

/**
 * What's wrong with a new post's poll (its content's `poll`, as the composer sends it: { options: [text…], multiple,
 * closes_at (seconds, or nothing) }), in words for the person, or null. It must be exactly as the site keeps one: its
 * options tidied, one choice or several, and when it closes.
 */
export function pollTrouble(poll, at = now()) {
  if (poll === undefined) return null;
  if (poll === null || typeof poll !== "object" || !Array.isArray(poll.options)) return "Unexpected poll details.";
  const options = poll.options.slice(0, MAX_OPTIONS + 1).map(clean).filter(Boolean);
  if (options.length < 2) return "A poll needs at least two options.";
  if (options.length > MAX_OPTIONS) return `A poll can have up to ${MAX_OPTIONS} options.`;
  if (options.some((o) => o.length > MAX_OPTION)) return `Options can be up to ${MAX_OPTION} characters.`;
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return "Each option needs to be different.";
  if (poll.closes_at !== null && typeof poll.closes_at === "object") return "Pick a closing date within the next year.";
  const closes = poll.closes_at === undefined || poll.closes_at === null || poll.closes_at === "" ? null : Number(poll.closes_at);
  if (closes !== null && (!Number.isSafeInteger(closes) || closes <= at || closes > at + LONGEST)) return "Pick a closing date within the next year.";
  const kept = { options, multiple: poll.multiple === true || poll.multiple === 1 ? 1 : 0, closes_at: closes };
  return JSON.stringify(kept) === JSON.stringify({ options: poll.options, multiple: poll.multiple, closes_at: poll.closes_at })
    ? null : "That poll isn't as written.";
}

const bitCount = (n) => n.toString(2).replace(/0/g, "").length;

/**
 * The options someone chose (their numbers) as bits, if that's a fair answer to this poll: options it has, and only
 * one unless it takes more. 0 takes their answer back. Null if it isn't fair.
 */
export function choicesMask(list, row) {
  if (!Array.isArray(list) || list.length > MAX_OPTIONS) return null;
  const n = JSON.parse(row.options).length;
  let mask = 0;
  for (const value of list) {
    const i = typeof value === "string" && /^\d{1,2}$/.test(value) ? Number(value) : value;
    if (!Number.isInteger(i) || i < 0 || i >= n) return null;
    mask |= 1 << i;
  }
  return !row.multiple && bitCount(mask) > 1 ? null : mask;
}

