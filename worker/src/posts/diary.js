// The diary (PROTOCOL.md 7.12): the owner's posts for nobody but them, locked in their browser
// (public/static/diary.js) before they're signed, so this site keeps and passes on only what it can't read. Its key is
// never here: only copies, each locked with something the site never has (the owner's recovery code, or a passkey's own
// secret), for the owner's browsers to unlock it with.
import { idOrNull, json, now, readJson } from "../base/util.js";
import { getSetting, SETTING, setSetting } from "../base/settings.js";
import { ownIdentity } from "../owner/owner.js";

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
/** A locked copy of the diary key, as the site keeps it: base64url of 12 bytes of IV, 32 of key and 16 of tag. */
export const WRAPPED_RE = /^[A-Za-z0-9_-]{80}$/;
// What a locked entry holds (its content's `sealed`): which way it's locked, its IV, and what's locked.
const SEALED_IV_LENGTH = 16; // base64url of 12 bytes
// Up to 5,000 characters in any script (4 bytes each at most) and labels, locked: the content's own limit (16 KiB,
// records.js MAX_CONTENT) is what holds it.
const MAX_SEALED = 16_000;

/**
 * What a page that may show or write diary entries needs: the locked copies of the key, the owner's passkeys (by id,
 * to ask the right one for its secret), and their recovery key's public half (to tell a mistyped code before it locks
 * anything with it). Plain data.
 * @param {Env} env
 */
export async function diaryData(env) {
  const db = env.DB;
  const [keys, credentials, own] = await Promise.all([
    db.prepare("SELECT kind, credential, wrapped FROM diary_keys ORDER BY created_at").all(),
    db.prepare("SELECT id FROM credentials ORDER BY created_at").all(),
    ownIdentity(db), // the owner's own identity, as their site keeps it (not the identities it has learnt of others)
  ]);
  return { keys: keys.results.map((k) => ({ kind: String(k.kind), credential: String(k.credential), wrapped: String(k.wrapped) })),
    credentials: credentials.results.map((c) => String(c.id)), recovery: own?.state?.current?.recovery ?? null };
}

/**
 * GET /_admin/diary/keys: diaryData (the page making a new recovery code locks the diary with it too). POST {kind,
 * credential, wrapped, check}: a locked copy of the diary key, from the owner's browser. `check` is the key's own
 * fingerprint (static/diary.js keyCheck: reveals nothing of it), kept with the first copy, and every later copy must
 * have the same: so a second "set up" (an old tab, another device) can't fork the diary into two keys.
 *   recovery  `credential`: the recovery key's public half it's locked for, the identity's (or the one it's changing
 *             to). Set up once; locked again only for a new recovery code, which needs a passkey, never the session
 *             alone. Until anything's in the diary, setting up again replaces it all.
 *   passkey   `credential`: one of the owner's passkeys here.
 * @param {Request} request @param {Env} env
 */
export async function handleDiaryKeys(request, env) {
  if (request.method === "GET") return json(await diaryData(env));
  if (request.method !== "POST") return new Response("Not found", { status: 404 });
  const db = env.DB;
  const body = await readJson(request);
  const wrapped = typeof body.wrapped === "string" && WRAPPED_RE.test(body.wrapped) ? body.wrapped : null;
  const check = idOrNull(body.check); // the diary key's fingerprint (diary_check)
  const credential = String(body.credential ?? "");
  if (!wrapped || !check) return json({ error: "That didn't work." }, 400);
  const [kept, entries, recovery] = await Promise.all([
    getSetting(db, SETTING.diaryCheck),
    db.prepare("SELECT 1 FROM items WHERE json_extract(content, '$.sealed') IS NOT NULL LIMIT 1").first(),
    db.prepare("SELECT credential FROM diary_keys WHERE kind = 'recovery'").first(),
  ]);
  const same = kept === check;
  const already = json({ error: "Your diary's already set up: unlock it instead." }, 409);
  if (body.kind === "recovery") {
    const own = await ownIdentity(db);
    const codes = [own?.state?.current?.recovery, own?.state?.pending?.recovery].filter(Boolean);
    if (!codes.includes(credential)) return json({ error: "That isn't your recovery code." }, 400);
    if (entries && (!same || recovery?.credential === credential)) return already;
    await db.batch([
      // A new diary (nothing in it yet): any copies of an earlier key go.
      ...(same ? [] : [db.prepare("DELETE FROM diary_keys"),
        setSetting(db, SETTING.diaryCheck, check)]),
      db.prepare("DELETE FROM diary_keys WHERE kind = 'recovery'"),
      db.prepare("INSERT INTO diary_keys (kind, credential, wrapped, created_at) VALUES ('recovery', ?, ?, ?)").bind(credential, wrapped, now()),
    ]);
    return json({ ok: true });
  }
  if (body.kind !== "passkey" || !(await db.prepare("SELECT 1 FROM credentials WHERE id = ?").bind(credential).first())) {
    return json({ error: "That didn't work." }, 400);
  }
  if (!same) return already;
  await db.prepare(`INSERT INTO diary_keys (kind, credential, wrapped, created_at) VALUES ('passkey', ?1, ?2, ?3)
    ON CONFLICT (kind, credential) DO UPDATE SET wrapped = ?2`).bind(credential, wrapped, now()).run();
  return json({ ok: true });
}

/**
 * A diary entry, as a piece of a WHERE on `items` (alias `a`): a post for nobody but the owner (an audience of no one,
 * so nobody invited) and not an event (an event with all its guests taken off reads the same). checkNewPost (items.js)
 * makes every such post a locked one, so this and "has `sealed` content" agree; this is the one for lists, the other
 * (handleDiaryKeys) asks the different question "is anything locked at all?".
 */
export const diaryEntrySql = (a = "i") => `${a}.audience = 'invited' AND NOT EXISTS (SELECT 1 FROM item_guests g WHERE g.item = ${a}.id)
  AND json_extract(${a}.content, '$.type') != 'event'`;

/** Whether a post's `sealed` content is a locked diary entry's shape: {v: 1, iv, data}, nothing else. */
export const sealedOk = (sealed) => Boolean(sealed) && typeof sealed === "object" && Object.keys(sealed).sort().join() === "data,iv,v"
  && sealed.v === 1 && typeof sealed.iv === "string" && sealed.iv.length === SEALED_IV_LENGTH && B64URL_RE.test(sealed.iv)
  && typeof sealed.data === "string" && sealed.data.length > 0 && sealed.data.length <= MAX_SEALED && B64URL_RE.test(sealed.data);
