// Formatting helpers: dates, numbers, text and links, the same on every page.
import { escape } from "../base/util.js";
import { unescaped } from "./html.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
  "November", "December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONDON = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "numeric",
  day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" });
const URL_RE = /https?:\/\/[^\s<>"]+/g;

export const EMOJI = { Like: "👍", Love: "❤️", Haha: "😆", Wow: "😮", Sad: "😢", Angry: "😠", Care: "🤗" };

/** Whether `ts` is a time a calendar has: another site may send any whole number (security review 2027-01 R5). */
const drawable = (ts) => Boolean(ts) && !Number.isNaN(new Date(ts * 1000).getTime());

/** @returns {{ year: number, month: number, day: number, hour: number, minute: number, weekday: number }} */
function local(ts) {
  const p = Object.fromEntries(LONDON.formatToParts(new Date(ts * 1000)).map(({ type, value }) => [type, Number(value)]));
  return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute, weekday: new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() };
}

const pad = (n) => String(n).padStart(2, "0");

export function fmtDatetime(ts) {
  if (!drawable(ts)) return "";
  const t = local(ts);
  return `${WEEKDAYS[t.weekday]} ${t.day} ${MONTHS[t.month - 1]} ${t.year}, ${pad(t.hour)}:${pad(t.minute)}`;
}

/** 'just now', '5 min ago', '3 hr ago', then the date: for comments, which are mostly read soon after. */
export function fmtAgo(ts) {
  const seconds = Math.floor(Date.now() / 1000) - ts;
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} hr ago`;
  return fmtDate(ts);
}

export function fmtDate(ts) {
  if (!drawable(ts)) return "";
  const t = local(ts);
  return `${t.day} ${MONTHS[t.month - 1]} ${t.year}`;
}

/** '9 Nov': a day without its year, for things that happened lately (the Update page). */
/** A moment, to the minute, in UTC, for what a check of a site found (views/checks.js): "9 Nov 2026, 14:05 UTC". */
export const when = (seconds) => new Date(seconds * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
export const shortDay = (seconds) => new Date(seconds * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" });

export function fmtMonth(ts) {
  if (!drawable(ts)) return "";
  const t = local(ts);
  return `${FULL_MONTHS[t.month - 1]} ${t.year}`;
}

/** '3 – 9 Aug 2015', '28 Jul – 9 Aug 2015' or '2014 – 2016'. */
export function dateRange(start, end) {
  if (!drawable(start) || !drawable(end || start)) return "";
  const a = local(start);
  const b = local(end || start);
  const dm = (t) => `${t.day} ${MONTHS[t.month - 1]}`;
  if (a.year === b.year && a.month === b.month && a.day === b.day) return fmtDate(start);
  if (a.year !== b.year) {
    return ((end || start) - start) / 86400 > 90 ? `${a.year} – ${b.year}` : `${dm(a)} ${a.year} – ${dm(b)} ${b.year}`;
  }
  if (a.month !== b.month) return `${dm(a)} – ${dm(b)} ${b.year}`;
  return `${a.day} – ${dm(b)} ${b.year}`;
}

/**
 * Words as a page shows them: escaped, with web addresses as links, and @names highlighted where `mentions` (the post's
 * or comment's own list, from records.js `pickedMentions`) has them. Words typed as "@Someone" that aren't in the list stay plain.
 * @param {string | null | undefined} text
 * @param {{ name: string }[]} [mentions]
 */
export function linkify(text, mentions = []) {
  if (typeof text !== "string" || !text) return ""; // (words that aren't text, kept before sites refused them, are none)
  const names = [...new Set((mentions ?? []).map((m) => m?.name).filter((n) => typeof n === "string" && n))]
    .sort((a, b) => b.length - a.length); // the longest first, so "@Ann Example" wins over "@Ann"
  const said = names.length
    // Matched in the words once escaped, so a name with & or < in it is escaped the same way first.
    ? new RegExp(`(^|[^\\w@])@(${names.map((n) => escape(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\w])`, "gu") : null;
  const words = (part) => (said
    ? escape(part).replace(said, (_, before, name) => `${before}<strong class="mention">@${name}</strong>`)
    : escape(part));
  let out = "";
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    out += words(text.slice(last, m.index));
    out += `<a href="${escape(m[0])}" target="_blank" rel="noopener noreferrer">${escape(m[0])}</a>`;
    last = m.index + m[0].length;
  }
  return unescaped(out + words(text.slice(last)), "every part escaped above, and links only to http(s) addresses");
}

export function safeUrl(url) {
  return url && (url.startsWith("http://") || url.startsWith("https://")) ? url : null;
}

/** 'Ste Millington shared a link.' -> 'Shared a link.' */
export function summary(title, myName) {
  if (!title) return "";
  if (title.startsWith(`${myName} `)) title = title.slice(myName.length + 1);
  return title.slice(0, 1).toUpperCase() + title.slice(1);
}

/** A photo or video, from the media store. */
export const mediaUrl = (m) => `/files/${m.hash}`;

/** Small version of a photo for grids; videos and unreadable photos fall back to the original. */
export function thumbUrl(m) {
  return m.thumb_hash ? `/files/${m.thumb_hash}` : mediaUrl(m);
}

/** Width / height, clamped so panoramas and very tall shots don't wreck a grid row. */
export function aspect(m) {
  if (m.width && m.height) return Math.round(Math.min(Math.max(m.width / m.height, 0.5), 2.5) * 1000) / 1000;
  return m.kind === "photo" ? 1.5 : Math.round((16 / 9) * 1000) / 1000;
}

export const number = (n) => Number(n).toLocaleString("en-GB");

/** "1 photo", "3 photos": `word` in the plural by adding an s (the one case that needs more is written out where it's said). */
export const count = (n, word) => `${number(n)} ${word}${Number(n) === 1 ? "" : "s"}`;
