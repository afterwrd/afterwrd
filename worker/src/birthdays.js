// Birthdays (PROTOCOL.md 7.11, migrations/0070). The owner may let their friends know their birthday (day and month,
// never the year), and have a birthday post put up on their page on the day, where friends' wishes go as comments, all in
// one place. Nothing else: no reminders, no notifications, nothing asking anyone to reply or like.
//
// Everything on the owner's page is signed in their own browser, so their site can't speak for them. A birthday post is
// the one exception, and a narrow one: the owner signs their say-so once (a `birthday` statement, made in the background
// by a browser that signs for them, as their signed name is), and on the day their site puts up a post of fixed shape,
// {type: "birthday", year, month, day}, with no words of its own, signed with its hosting key. Friends' sites take such a
// post only if it's exactly that shape, on the day, and the owner's signed say-so, which their site sent them, agrees.
// So the most a site could ever do with it is put up "It's Ann's birthday" on Ann's birthday, if Ann said it may.
import { b64url, checkAs, decode, encode, fromB64url } from "../public/static/signed.js";
import { makeRecord } from "../public/static/records.js";
import { checkDelegation } from "./identity.js";
import { keptStamp, stampKept } from "./records.js";
import { hostingKey } from "./keys.js";
import { today } from "./calendar.js";
import { json, now, pageData, Refusal } from "./util.js";
import { messagePage } from "./views/pages.js";

const AHEAD = 300; // a statement's time may be this far ahead of the clock reading it
// How far from the day a birthday post's site may have put it up: a day either side of anywhere's date.
const DAY_SLACK = 36 * 3600;

const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
/** A day and month that exist in some year (29 February included). */
const validDay = (month, day) => Number.isSafeInteger(month) && month >= 1 && month <= 12 && Number.isSafeInteger(day) && day >= 1 && day <= daysIn(2024, month);
const get = async (db, key) => {
  const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  try { return row ? JSON.parse(String(row.value)) : null; } catch { return null; }
};
const put = (db, key, value) => db.prepare("INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2")
  .bind(key, JSON.stringify(value));

/** The owner's choice: {month, day, share, post, zone}, or null if they've never said. @param {D1Database} db */
export const birthdayChoice = (db) => get(db, "birthday");

/** What the owner's signed say-so should say now: {on, month?, day?, post?}, or null if there's nothing to say. */
async function wanted(db) {
  const choice = await birthdayChoice(db);
  if (!choice) return null;
  return choice.share ? { on: true, month: choice.month, day: choice.day, post: Boolean(choice.post) } : { on: false };
}

/**
 * The birthday statement for a browser that signs for the owner to sign, in the background (as the signed name is:
 * ownprofile.js), when the one kept doesn't say what the owner's chosen, or the browser key it was signed with runs out
 * within a day; null when it's fine, or there's nothing to say. Base64url.
 * @param {D1Database} db
 */
export async function birthdayToSign(db, { renew = false } = {}) {
  const want = await wanted(db);
  const own = await db.prepare("SELECT person FROM own_identity WHERE id = 1").first();
  if (!want || !own) return null;
  const kept = await get(db, "birthday_signed");
  let same = false;
  try {
    const said = kept && decode(fromB64url(kept.bytes));
    const until = kept && decode(fromB64url(kept.delegation.bytes))?.expires;
    same = Boolean(said) && said.on === want.on && (!want.on || (said.month === want.month && said.day === want.day && said.post === want.post));
    if (same && until > now() + 86400) return null;
  } catch {}
  // In the background (`renew`), only the same say-so again, as its key runs out: a new one is signed only when the
  // owner saves it on its page (static/birthdaypage.js), so someone with their session alone can't have their browser
  // sign a birthday they didn't choose.
  if (renew && !same) return null;
  return b64url(encode({ v: 2, kind: "birthday", person: String(own.person), ...want, at: now() }));
}

/**
 * Keeps a birthday statement a browser that signs for the owner signed (birthdayToSign's), with the delegation behind it,
 * to send friends' sites. POST /_admin/birthday/sign {bytes, key, signature}.
 */
export async function keepBirthday(env, { bytes: text, key, signature }) {
  const db = env.DB;
  const own = await db.prepare("SELECT person FROM own_identity WHERE id = 1").first();
  const bytes = typeof text === "string" ? fromB64url(text) : null;
  const said = bytes && decode(bytes);
  const want = await wanted(db);
  if (!own || !said || !want || said.v !== 2 || said.kind !== "birthday" || said.person !== own.person || said.on !== want.on
    || (want.on && (said.month !== want.month || said.day !== want.day || said.post !== want.post))
    || !Number.isSafeInteger(said.at) || Math.abs(said.at - now()) > AHEAD || !/^[A-Za-z0-9_-]{43}$/.test(key ?? "")) {
    return { error: "That didn't work.", status: 400 };
  }
  const allowed = await db.prepare("SELECT bytes, proof FROM delegations WHERE key = ? AND expires_at > ?").bind(key, now()).first();
  if (!allowed || !(await checkAs("birthday", key, bytes, String(signature ?? "")))) return { error: "That didn't work.", status: 400 };
  // Stamped by this site as it keeps it: readers check the browser key at that time (security review 2026-12 A3).
  await put(db, "birthday_signed", { bytes: text, key, signature, delegation: { bytes: String(allowed.bytes), proof: JSON.parse(String(allowed.proof)) },
    stamp: await stampKept((await hostingKey(env)).privateKey, "birthday", bytes, now()) }).run();
  return { ok: true };
}

/** The owner's signed say-so, as friends' sites are sent it (friendhost.js ?since), or null. @param {D1Database} db */
export const birthdaySigned = (db) => get(db, "birthday_signed");

/**
 * A friend's birthday statement as their site sent it (`envelope`: {bytes, key, signature, delegation}), checked against
 * their identity (`state`): {on, month, day, post, at}, or null if it isn't theirs or isn't one.
 */
export async function checkBirthday(envelope, state, clock = now()) {
  const bytes = typeof envelope?.bytes === "string" ? fromB64url(envelope.bytes) : null;
  const said = bytes && decode(bytes);
  if (!said || said.v !== 2 || said.kind !== "birthday" || said.person !== state.id || typeof said.on !== "boolean"
    || !Number.isSafeInteger(said.at) || said.at > clock + AHEAD) return null;
  if (said.on && (!validDay(said.month, said.day) || typeof said.post !== "boolean")) return null;
  // Its owner's site's stamp, when it kept it (security review 2026-12 A3), as for a signed name (identities.js
  // checkProfile). `stamped` is kept with it, so what's kept without one can go once one is needed (backstamp.js).
  const stamped = await keptStamp(envelope.stamp, "birthday", bytes, state, clock);
  if (stamped === false || (stamped !== null && said.at > stamped + AHEAD)) return null;
  const delegation = typeof envelope.delegation?.bytes === "string" ? fromB64url(envelope.delegation.bytes) : null;
  const key = delegation && (await checkDelegation(delegation, envelope.delegation.proof, state, stamped ?? said.at));
  if (!key || key !== envelope.key || !(await checkAs("birthday", key, bytes, envelope.signature))) return null;
  const mark = stamped === null ? {} : { stamped: true };
  return said.on ? { on: true, month: said.month, day: said.day, post: said.post, at: said.at, ...mark } : { on: false, at: said.at, ...mark };
}

/** Keeps a friend's checked birthday statement for connection `id`, unless the one kept is as new or newer. */
export async function keepFriendBirthday(db, id, checked) {
  const row = await db.prepare("SELECT birthday FROM connections WHERE id = ?").bind(id).first();
  let kept = null;
  try { kept = row?.birthday ? JSON.parse(String(row.birthday)) : null; } catch {}
  if (kept && kept.at >= checked.at) return;
  await db.prepare("UPDATE connections SET birthday = ? WHERE id = ?").bind(JSON.stringify(checked), id).run();
}

/**
 * Whether a post its host signed (`content`, taken at `taken`) is a birthday post this friend's site may take: exactly
 * {type: "birthday", year, month, day}, its day the one the friend's signed say-so (`birthday`, as kept) names, with a
 * post allowed, and put up within a day of that date (anywhere in the world).
 */
export function birthdayPostFits(content, birthday, taken, clock = now()) {
  if (!content || typeof content !== "object" || Object.keys(content).sort().join() !== "day,month,type,year") return false;
  const { type, year, month, day } = content;
  if (type !== "birthday" || !birthday?.on || !birthday.post || month !== birthday.month || day !== birthday.day) return false;
  // When it was put up is its host's word: never later than now here, give or take the slack (so never a year ahead).
  if (!Number.isSafeInteger(year) || year < 2026 || !Number.isFinite(taken) || taken > clock + DAY_SLACK) return false;
  const on = Date.UTC(year, month - 1, Math.min(day, daysIn(year, month))) / 1000; // 29 February: the 28th in other years
  return taken >= on - DAY_SLACK && taken < on + 86400 + DAY_SLACK;
}

/**
 * Puts up the owner's birthday post, if today's their birthday where they are, they've said it may, their signed say-so
 * is kept (so friends' sites will take it), and it isn't up yet this year. Asked by friends' sites' pulls and Home, so
 * it goes up the first time anyone looks on the day. Returns the post's id, or null.
 * @param {Env} env @param {string} origin
 */
export async function birthdayPostDue(env, origin) {
  const db = env.DB;
  const [choice, signed] = await Promise.all([birthdayChoice(db), birthdaySigned(db)]);
  if (!choice?.share || !choice.post || !signed) return null;
  const when = today(choice.zone || "Europe/London");
  const due = Math.min(choice.day, daysIn(when.year, choice.month));
  if (when.month !== choice.month || when.day !== due) return null;
  // Once a year: claimed before it's made, so two requests at once don't both make one.
  const claimed = await db.prepare(`INSERT INTO settings (key, value) VALUES ('birthday_posted', ?1)
    ON CONFLICT (key) DO UPDATE SET value = ?1 WHERE settings.value != ?1 RETURNING key`).bind(String(when.year)).first();
  if (!claimed) return null;
  const { takePost } = await import("./items.js");
  const { queueItemNote } = await import("./notes.js");
  const { ownHost } = await import("./items.js");
  const key = await hostingKey(env);
  const host = await ownHost(env);
  if (!host) return null;
  const content = { type: "birthday", year: when.year, month: choice.month, day: choice.day };
  const made = await makeRecord({ kind: "item", author: host.person, host: host.person }, content, key);
  const post = { record: decode(fromB64url(made.sent.record)), content };
  try {
    const taken = await takePost(env, host, { sent: made.sent, post, photosSent: [], photos: [], guests: [] });
    await queueItemNote(env, origin, taken.id);
    return taken.id;
  } catch (error) {
    // Not up after all: let the next look try again.
    await db.prepare("DELETE FROM settings WHERE key = 'birthday_posted' AND value = ?").bind(String(when.year)).run();
    console.error("Birthday post:", error?.message);
    return null;
  }
}

/**
 * The owner's birthday choices (GET /_admin/birthday, its page; POST, saved). `zone`: where they are, as Cloudflare
 * tells (request.cf.timezone), so "on the day" means their day.
 */
export async function saveBirthday(db, form, zone) {
  const month = Number(form.get("month"));
  const day = Number(form.get("day"));
  const share = form.get("share") === "1";
  if (share && !validDay(month, day)) throw new Refusal("Choose the day and month of your birthday.");
  const was = await birthdayChoice(db);
  await put(db, "birthday", { month: share ? month : was?.month ?? null, day: share ? day : was?.day ?? null, share, post: share && form.get("post") === "1",
    zone: typeof zone === "string" && /^[\w+\-/]{1,64}$/.test(zone) ? zone : was?.zone ?? "Europe/London" }).run();
}

/**
 * GET /_admin/birthday (the page), POST /_admin/birthday (the choices: day, month, share, post) and POST
 * /_admin/birthday/sign (a browser's signed say-so: keepBirthday).
 * @param {Request} request @param {Env} env @param {URL} url @param {any} owner
 */
export async function handleBirthday(request, env, url, owner) {
  const db = env.DB;
  // What the page signs once the owner has saved their choices (static/birthdaypage.js).
  if (url.pathname === "/_admin/birthday/to-sign") {
    if (request.method !== "GET") return new Response("Not found", { status: 404 });
    return json({ bytes: await birthdayToSign(db) });
  }
  if (url.pathname === "/_admin/birthday/sign") {
    if (request.method !== "POST") return new Response("Not found", { status: 404 });
    const kept = await keepBirthday(env, await request.json().catch(() => ({})));
    return kept.error ? json({ error: kept.error }, kept.status) : json({ ok: true });
  }
  if (request.method === "GET") {
    const { headerMe } = await import("./photos.js");
    const { birthdayPage } = await import("./views/birthday.js");
    const [choice, signed] = await Promise.all([birthdayChoice(db), birthdaySigned(db)]);
    return new Response(String(birthdayPage(pageData(env, { choice, signed: Boolean(signed), me: await headerMe(db, owner) }))),
      { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (request.method !== "POST") return new Response("Not found", { status: 404 });
  try {
    await saveBirthday(db, await request.formData().catch(() => new FormData()), request.cf?.timezone);
  } catch (error) {
    if (error instanceof Refusal) return new Response(String(messagePage(error.message, { href: "/_admin/birthday", label: "Go back" })),
      { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } });
    throw error;
  }
  return Response.redirect(`${url.origin}/_admin/birthday`, 303);
}
