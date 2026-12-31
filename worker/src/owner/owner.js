// Who the owner is, as this site keeps it: the readers every request leans on, in one place. The owner's row is
// `own_identity` (id 1; written only by keyroutes.js and ownchain.js, which hold the flows that change it): their person id, their chain of
// signed identity documents, the profile a browser that signs for them last signed, and where they're moving to. Each
// reader takes only the columns it needs, as the chain can be 200 documents.
// Also: their profile picture and cover (profilePictures), the owner's signed profile (ownProfile), the owner's name, as the users table has it (ownerName), and what a
// browser that signs for the owner should sign next (profileToSign).
// (ownHost needs the hosting key, kept in hostingkey.js, so this file and hostingkey.js import each other; they only call
// each other's functions, never at start-up.)
import { b64url, decode, encode, fromB64url } from "../../public/static/signed.js";
import { readChain, seenTimes } from "../signed/identities.js";
import { hostingKey } from "./hostingkey.js";
import { callError } from "../signed/sites.js";
import { now } from "../base/util.js";
import { SETTING } from "../base/settings.js";

/**
 * The owner's identity as this site reads it now: {person, chain, state}, or null before they've set up signing.
 * @param {D1Database} db
 */
export async function ownIdentity(db) {
  const row = await db.prepare("SELECT person, chain FROM own_identity WHERE id = 1").first();
  if (!row) return null;
  const chain = JSON.parse(String(row.chain)).map(({ bytes, sig }) => ({ bytes: fromB64url(bytes), sig }));
  // A group's site reads its own with its owner's identity beside it (identities.js readChain). (Only its own
  // documents' times are read: identity_seen holds every identity this site has met, thousands of rows on a big site.)
  const state = await readChain(db, chain, await seenTimes(db, chain), now(), { own: true });
  return state ? { person: String(row.person), chain, state } : null;
}

/**
 * The owner's signed profile as this site keeps it (their name, signed by a browser that signs for them, and the
 * delegation behind it), as it goes beside a call that names them; null before a browser has signed one.
 * @param {D1Database} db
 */
export async function ownProfile(db) {
  const row = await db.prepare("SELECT profile FROM own_identity WHERE id = 1").first();
  return row?.profile ? JSON.parse(String(row.profile)) : null;
}

/** The owner's person id, or null before they've set up signing. @param {D1Database} db @returns {Promise<string | null>} */
export async function ownPerson(db) {
  const row = await db.prepare("SELECT person FROM own_identity WHERE id = 1").first();
  return row ? String(row.person) : null;
}

/** This site as host: the owner's person id and the hosting key; null before signing is set up. */
export async function ownHost(env) {
  const person = await ownPerson(env.DB);
  return person ? { person, privateKey: (await hostingKey(env)).privateKey } : null;
}

/**
 * Whether the owner's identity is kept here: signing is set up. Unlike hasIdentity, an identity still being brought
 * from another site (move_in) doesn't count. A group's site asks it of its own identity.
 * @param {D1Database} db
 */
export async function signingSetUp(db) {
  return Boolean(await db.prepare("SELECT 1 FROM own_identity WHERE id = 1").first());
}

/** The owner's person id as SQL, for `person NOT IN (${OWN_PERSON_SQL})` in a query: none before signing is set up. */
export const OWN_PERSON_SQL = "SELECT person FROM own_identity WHERE id = 1";

/**
 * The owner's identity without its chain: {person, length (how many documents), profile (signed, as kept; or null)};
 * null before signing is set up. What a friend's or group's site is told so it reads the chain again when it grows.
 * @param {D1Database} db
 */
export async function ownSummary(db) {
  const row = await db.prepare("SELECT person, json_array_length(chain) AS length, profile FROM own_identity WHERE id = 1").first();
  return row ? { person: String(row.person), length: Number(row.length), profile: row.profile ? JSON.parse(String(row.profile)) : null } : null;
}

/**
 * The owner's identity as it's sent to other sites: {person, chain (as stored: [{bytes, sig}], base64url), profile
 * (or null)}; null before signing is set up. The whole chain, so only for answers that carry it.
 * @param {D1Database} db
 */
export async function ownWire(db) {
  const row = await db.prepare("SELECT person, chain, profile FROM own_identity WHERE id = 1").first();
  return row ? { person: String(row.person), chain: JSON.parse(String(row.chain)), profile: row.profile ? JSON.parse(String(row.profile)) : null } : null;
}

/** Whether the owner has set up signing yet, or is bringing their identity here from another site (move.js). */
export async function hasIdentity(db) {
  return Boolean(await db.prepare("SELECT 1 FROM own_identity WHERE id = 1 UNION ALL SELECT 1 FROM move_in WHERE id = 1 LIMIT 1").first());
}

/**
 * This site's own address, as the owner's identity says it is now (what its signed calls name as `from`): one row.
 * @param {D1Database} db
 */
export async function ownOrigin(db) {
  const row = await db.prepare("SELECT chain, moving_to, moving_at FROM own_identity WHERE id = 1").first();
  if (!row) throw callError("Set up signing first, in Your devices.", 0);
  const origins = JSON.parse(String(row.chain)).map((d) => decode(fromB64url(d.bytes))?.origin);
  // A move not yet in effect: the address before it.
  if (row.moving_to && Number(row.moving_at) > now()) return origins.filter((o) => o !== row.moving_to).at(-1);
  return origins.at(-1);
}

/**
 * Where the owner is moving, or has moved, as this site keeps it: {to, at, done} (done: it's in effect, so this site
 * only says where they've gone); null if they aren't. Cheap: one row.
 * @param {D1Database} db @param {string | null} origin this site's address (null: wherever they're moving, even here)
 */
export async function ownMove(db, origin) {
  const row = await db.prepare("SELECT moving_to, moving_at FROM own_identity WHERE id = 1").first();
  if (!row?.moving_to || row.moving_to === origin) return null;
  return { to: String(row.moving_to), at: Number(row.moving_at), done: Number(row.moving_at) <= now() };
}

/** The owner's name, as the users table has it; "Someone" if there's no one yet. @param {D1Database} db */
export async function ownerName(db) {
  const owner = await db.prepare("SELECT name FROM users LIMIT 1").first();
  return owner?.name ?? "Someone";
}

/**
 * The profile for a browser that signs for the owner to sign, in the background (nav.js, static/signprofile.js), when
 * the one kept doesn't say their name now, or the browser key it was signed with has run out; null when it's fine (or
 * signing isn't set up). Base64url.
 */
export async function profileToSign(db, owner) {
  const row = await db.prepare("SELECT person, profile FROM own_identity WHERE id = 1").first();
  if (!row) return null;
  try {
    const kept = row.profile ? JSON.parse(String(row.profile)) : null;
    const said = kept && decode(fromB64url(kept.bytes));
    const until = kept && decode(fromB64url(kept.delegation.bytes))?.expires;
    if (said?.name === owner.name && until > now() + 86400) return null;
  } catch {}
  return b64url(encode({ v: 2, kind: "profile", person: row.person, name: owner.name, at: now() }));
}

/** The settings keys of the owner's chosen profile picture and cover (photos.js choosePicture): each a photo's hash. */
export const PICTURE_KEYS = { profile: SETTING.profileHash, cover: SETTING.coverHash };

/**
 * The owner's profile picture and cover: the ones chosen here (settings), if those photos are still here, or else
 * Facebook's, from the download.
 */
export async function profilePictures(db) {
  const [chosen, facebook] = await db.batch([
    db.prepare(`SELECT s.key, m.id, m.hash, m.thumb_hash FROM settings s
      JOIN media m ON m.hash = s.value WHERE s.key IN (?1, ?2) GROUP BY s.key`).bind(PICTURE_KEYS.profile, PICTURE_KEYS.cover),
    db.prepare(`SELECT ?1 AS key, m.id, m.hash, m.thumb_hash FROM facebook_people p JOIN media m ON m.id = p.profile_media_id
        WHERE p.is_me = 1 AND m.hash IS NOT NULL
      UNION ALL SELECT ?2, m.id, m.hash, m.thumb_hash FROM facebook_people p JOIN media m ON m.id = p.cover_media_id
        WHERE p.is_me = 1 AND m.hash IS NOT NULL`).bind(PICTURE_KEYS.profile, PICTURE_KEYS.cover),
  ]);
  const pick = (key) => chosen.results.find((r) => r.key === key) ?? facebook.results.find((r) => r.key === key) ?? null;
  return { profile: pick(PICTURE_KEYS.profile), cover: pick(PICTURE_KEYS.cover) };
}
