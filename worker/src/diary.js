// The diary (PROTOCOL.md 7.12, migrations/0072): the owner's posts for nobody but them, locked in their browser
// (public/static/diary.js) before they're signed, so this site keeps and passes on only what it can't read. Its key is
// never here: only copies, each locked with something the site never has (the owner's recovery code, or a passkey's own
// secret), for the owner's browsers to unlock it with.
import { ownIdentity } from "./keys.js";
import { json, now } from "./util.js";

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const WRAPPED_LENGTH = 80; // base64url of 12 bytes of IV, 32 of key and 16 of tag
// What a locked entry holds (its content's `sealed`): which way it's locked, its IV, and what's locked.
const SEALED_IV_LENGTH = 16; // base64url of 12 bytes
const MAX_SEALED = 12_000;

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
 * POST /_admin/diary/keys {kind, credential?, wrapped}: a locked copy of the diary key, from the owner's browser. The
 * recovery copy is kept once (the first: setting up), a passkey's for each of the owner's passkeys.
 * @param {Request} request @param {Env} env
 */
export async function handleDiaryKeys(request, env) {
  if (request.method !== "POST") return new Response("Not found", { status: 404 });
  const db = env.DB;
  const body = await request.json().catch(() => ({}));
  const wrapped = typeof body.wrapped === "string" && body.wrapped.length === WRAPPED_LENGTH && B64URL_RE.test(body.wrapped) ? body.wrapped : null;
  if (!wrapped) return json({ error: "That didn't work." }, 400);
  if (body.kind === "recovery") {
    await db.prepare("INSERT OR IGNORE INTO diary_keys (kind, credential, wrapped, created_at) VALUES ('recovery', '', ?, ?)").bind(wrapped, now()).run();
    return json({ ok: true });
  }
  if (body.kind !== "passkey" || !(await db.prepare("SELECT 1 FROM credentials WHERE id = ?").bind(String(body.credential ?? "")).first())) {
    return json({ error: "That didn't work." }, 400);
  }
  await db.prepare(`INSERT INTO diary_keys (kind, credential, wrapped, created_at) VALUES ('passkey', ?1, ?2, ?3)
    ON CONFLICT (kind, credential) DO UPDATE SET wrapped = ?2`).bind(String(body.credential), wrapped, now()).run();
  return json({ ok: true });
}

/** Whether a post's `sealed` content is a locked diary entry's shape: {v: 1, iv, data}, nothing else. */
export const sealedOk = (sealed) => Boolean(sealed) && typeof sealed === "object" && Object.keys(sealed).sort().join() === "data,iv,v"
  && sealed.v === 1 && typeof sealed.iv === "string" && sealed.iv.length === SEALED_IV_LENGTH && B64URL_RE.test(sealed.iv)
  && typeof sealed.data === "string" && sealed.data.length > 0 && sealed.data.length <= MAX_SEALED && B64URL_RE.test(sealed.data);
