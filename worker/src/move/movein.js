// Moving a site with its identity (docs/signed-conversations.md): the new site's side, and the old site's answer to it
// (answerNewSite, POST /_p/moved). The old site's owner agreeing, and signing the change of address, is in keyroutes.js; the
// posts come afterwards with Download everything (move.js), which uses what's here to check them.
//   POST /_admin/import/move/identity/start   {from} -> {nonce, request, allow}: a move request for this site's passkey
//                                              to sign: this site's address, hosting key and that passkey
//   POST /_admin/import/move/identity/finish  {request, response} -> {go}: kept; `go` is the old site's page to agree on
//   POST /_admin/import/move/identity/fetch   the old site's identity, read again: whether it has signed the move, and
//                                              from when this site counts its 7 days (when it first saw it)
//   POST /_admin/import/move/identity/forget  stops the move here (the old site's side is cancelled there)
// Until the move takes effect here (7 days after this site first saw it), this site has no identity of its own: it
// signs nothing, takes no records and can't make friends. Then Bring everything over checks every list in the download
// against the identity as it was (verifyLists) and takes them as they are, signing their checkpoints with its own key.
// It also asks the old site, which still answers its new site once the move is in effect there (security review
// 2026-12 H1, H2), with a call signed as the owner from here:
//   POST <old site>/_p/moved  {lists: {after, upTo}} -> {lists: [{id, n, head}…], more}: its lists, to refuse a download
//                             older than what it holds (one made before the move took effect, or an old copy);
//                             {people: {kind, after}} -> {rows, more}: its friends, groups, who each post is for, and
//                             likes, which the download can't prove: only those it gives come.
import { checkList, CHECKPOINT, signHead } from "../signed/lists.js";
import { makeRules } from "../groupsite/memberrules.js";
import { checkPasskeyProof, moveOf } from "../signed/identitychain.js";
import { checkProfile } from "../signed/profiles.js";
import { confirmFrom, fetchServed, identityState, learnIdentity, noteSeen, parseChain, readChain, seenTimes } from "../signed/identities.js";
import { hostingKey } from "../owner/hostingkey.js";
import { proofFrom } from "../owner/ownchain.js";
import { bodyBytes, bodyJson } from "../signed/caller.js";
import { checkCall, signCall } from "../signed/signedcalls.js";
import { recordOf } from "../../public/static/records.js";
import { readChallenge, spendChallenge, withChallenge } from "../owner/challenge.js";
import { itemFromList } from "../posts/itemlist.js";
import { siteOrigin } from "../signed/sites.js";
import { b64url, decode, encode, fingerprintOf, fromB64url, utf8 } from "../../public/static/signed.js";
import { json, now, randomToken, readJson, Refusal } from "../base/util.js";
import { ownIdentity, ownMove, signingSetUp } from "../owner/owner.js";
import { friendSql } from "../copies/predicates.js";

const VERIFY_BATCH = 20;
const LISTS_AT_ONCE = 1000;
const PEOPLE_AT_ONCE = 5000;
const PEOPLE_KINDS = ["friends", "groups", "guests", "likes"];

/**
 * The move here, as this site sees it now; null if there isn't one. `stage`:
 *   "agree"      asked: waiting for the owner to agree on their old site
 *   "waiting"    the old site has signed it; it takes effect here at `at`
 *   "ready"      in effect here: the posts can come (Bring everything over)
 *   "cancelled"  the old site's identity no longer says it's moving here
 * @param {Env} env @param {URL} url @param {{ asking?: boolean }} [options]
 */
export async function moveIn(env, url, { asking = true } = {}) {
  const row = await env.DB.prepare("SELECT from_origin, request, proof, person, chain FROM move_in WHERE id = 1").first();
  if (!row) return null;
  const base = { from: String(row.from_origin), request: String(row.request), proof: JSON.parse(String(row.proof)) };
  const chain = row.chain ? parseChain(JSON.parse(String(row.chain))) : null;
  if (!chain) return { ...base, stage: "agree", person: null, chain: null, state: null, at: null };
  // As any other site reads someone's identity: the move takes effect here once the old site says it has there.
  const state = await readChain(env.DB, chain, await seenTimes(env.DB, chain), now());
  const stage = !state || state.problem ? "cancelled" : state.current.origin === url.origin ? "ready"
    : state.pending?.origin === url.origin ? "waiting" : "cancelled";
  // Its 7 days are up here: ask the old site whether the move has taken effect there, and read it again.
  if (asking && stage === "waiting" && now() >= state.effectiveAt && (await refreshMove(env, url)).stage === "ready") return moveIn(env, url, { asking: false });
  return { ...base, stage, person: String(row.person), chain, state, at: moveOf(state)?.at ?? null };
}

export async function handleMoveIdentity(request, env, url, owner, path) {
  const body = await readJson(request);
  if (path === "/start") return start(env, url, owner, body);
  if (path === "/finish") return finish(request, env, url, owner, body);
  if (path === "/fetch") return fetchMove(env, url);
  if (path === "/forget") {
    await env.DB.prepare("DELETE FROM move_in WHERE id = 1").run();
    return json({ ok: true });
  }
  return json({ error: "Not found." }, 404);
}

/** The passkey this device signed in with, as an identity document lists it. */
async function thisPasskey(env, url, owner) {
  const c = await env.DB.prepare("SELECT id, public_key FROM credentials WHERE id = ? AND user_id = ?").bind(owner.session_credential, owner.id).first();
  return c ? { id: String(c.id), key: String(c.public_key), origin: url.origin } : null;
}

const cannot = async (env) => {
  if (await signingSetUp(env.DB)) {
    return json({ error: "This site already has an identity of its own, so it can't take another's. Only a new site can." }, 409);
  }
  return null;
};

async function start(env, url, owner, { from: text }) {
  const busy = await cannot(env);
  if (busy) return busy;
  const typed = String(text ?? "").trim();
  const from = siteOrigin(/^[a-z]+:\/\//i.test(typed) ? typed : `https://${typed}`, env);
  if (!from) return json({ error: "That isn't a site's address." }, 400);
  if (from === url.origin) return json({ error: "That's this site. Type your old site's address." }, 400);
  const passkey = await thisPasskey(env, url, owner);
  if (!passkey) return json({ error: "Sign in again on this device first, with its passkey." }, 409);
  const requestBytes = encode({ v: 2, kind: "move", from, to: url.origin, hosting: (await hostingKey(env)).publicKey, passkey, at: now() });
  const nonce = randomToken();
  return withChallenge(env, "move", nonce, json({ nonce, request: b64url(requestBytes), allow: [passkey.id] }));
}

async function finish(request, env, url, owner, { request: text, response }) {
  const busy = await cannot(env);
  if (busy) return busy;
  const nonce = await readChallenge(request, env, "move");
  const bytes = typeof text === "string" && text.length < 4096 ? fromB64url(text) : null;
  const r = bytes && decode(bytes);
  const passkey = await thisPasskey(env, url, owner);
  // Only what start made: this site, its hosting key, this device's passkey.
  if (!nonce || !r || r.kind !== "move" || r.to !== url.origin || r.hosting !== (await hostingKey(env)).publicKey || !passkey
    || r.passkey?.id !== passkey.id || r.passkey.key !== passkey.key || !siteOrigin(r.from, env)) {
    return json({ error: "That didn't work. Try again." }, 400);
  }
  const proof = proofFrom(response, nonce, [await fingerprintOf("move", bytes)]);
  if (!(await checkPasskeyProof(proof, passkey, proof.statements[0])) || !(await spendChallenge(env, nonce))) {
    return json({ error: "Your passkey's signature didn't check. Try again." }, 400);
  }
  await env.DB.prepare(`INSERT OR REPLACE INTO move_in (id, from_origin, request, proof, person, chain, created_at)
    VALUES (1, ?, ?, ?, NULL, NULL, ?)`).bind(r.from, text, JSON.stringify(proof), now()).run();
  const move = b64url(utf8(JSON.stringify({ request: text, proof })));
  return json({ go: `${r.from}/_admin/keys/move?move=${move}` });
}

/**
 * Reads the old site's identity again (its own /.well-known/afterwrd) and keeps it if it says it's moving here: to this
 * address, with this site's hosting key and the passkey that asked. This site's 7 days run from when it first sees that.
 */
async function fetchMove(env, url) {
  const answer = await refreshMove(env, url);
  return answer.error ? json({ error: answer.error }, answer.status) : json(answer);
}

/**
 * fetchMove's work: {stage, at?}, or {error, status}. The old site's answer also says whether the move has taken effect
 * there (identities.js confirmFrom), which is when it does here.
 * @param {Env} env @param {URL} url
 */
async function refreshMove(env, url) {
  const row = await env.DB.prepare("SELECT from_origin, request FROM move_in WHERE id = 1").first();
  if (!row) return { error: "There's no move here to check.", status: 404 };
  const from = siteOrigin(String(row.from_origin), env);
  const asked = decode(fromB64url(String(row.request)));
  const answer = from ? await fetchServed(env, from) : null;
  if (!answer || answer === "gone") return { error: `Couldn't reach ${from ? new URL(from).host : "your old site"}. Try again in a moment.`, status: 502 };
  const { chain } = answer;
  let state = await readChain(env.DB, chain, await seenTimes(env.DB, chain), now());
  if (!state || state.problem) return { error: "Your old site's identity doesn't read cleanly, so it can't move here.", status: 400 };
  await noteSeen(env.DB, chain);
  if (await confirmFrom(env, chain, answer)) state = await readChain(env.DB, chain, await seenTimes(env.DB, chain), now());
  if (!state || state.problem) return { error: "Your old site's identity doesn't read cleanly, so it can't move here.", status: 400 };
  const target = state.pending?.origin === url.origin ? state.pending : state.current.origin === url.origin ? state.current : null;
  const ours = target && target.hosting === (await hostingKey(env)).publicKey
    && target.passkeys.some((p) => p.id === asked.passkey.id && p.key === asked.passkey.key && p.origin === url.origin);
  if (!ours) {
    // Agreed before, and not now: cancelled there. Kept as it now reads, so this page says so (moveIn).
    const had = await env.DB.prepare("UPDATE move_in SET chain = ? WHERE id = 1 AND chain IS NOT NULL")
      .bind(JSON.stringify(chain.map(({ bytes: b, sig }) => ({ bytes: b64url(b), sig })))).run();
    return { stage: had.meta.changes ? "cancelled" : "agree" };
  }
  await env.DB.prepare("UPDATE move_in SET person = ?, chain = ? WHERE id = 1")
    .bind(state.id, JSON.stringify(chain.map(({ bytes: b, sig }) => ({ bytes: b64url(b), sig })))).run();
  const move = moveOf(state);
  return { stage: state.current.origin === url.origin ? "ready" : "waiting", at: move?.at ?? null };
}

// --- taking the posts: checking every list in the download -------------------------------------------------------------

/**
 * How records in the download find writers' identities and browser keys: the owner's from the move; others' as this
 * site knows them, or from the download's copies of their identities, checked and learnt here (first seen now, so a
 * download can't shorten anyone's 7 days); browser keys from the download, each checked against its identity when used.
 */
function lookupsFor(env, mi) {
  return {
    async identityOf(person) {
      if (person === mi.person) return mi.state;
      const known = await identityState(env, person);
      if (known) return known;
      const row = await env.DB.prepare("SELECT chain, profile FROM identities_move WHERE person = ?").bind(person).first();
      let chain = null;
      try { chain = row && parseChain(JSON.parse(String(row.chain))); } catch {}
      const state = chain && (await learnIdentity(env, chain));
      if (!state || state.id !== person) return null;
      let profile = null;
      try { profile = row.profile ? JSON.parse(String(row.profile)) : null; } catch {}
      if (profile && (await checkProfile(profile, state))) {
        await env.DB.prepare("UPDATE identities SET profile = ? WHERE person = ? AND profile IS NULL").bind(JSON.stringify(profile), person).run();
      }
      return state;
    },
    async delegationOf(key) {
      const row = await env.DB.prepare("SELECT bytes, proof FROM known_delegations_move WHERE key = ?").bind(key).first();
      try { return row ? { bytes: String(row.bytes), proof: JSON.parse(String(row.proof)) } : null; } catch { return null; }
    },
  };
}

// --- asking the old site (security review 2026-12 H1, H2) ---------------------------------------------------------------

/**
 * POST /_p/moved, on the old site once the owner's move is in effect here: answers only a call signed as the owner by
 * the site their identity has moved to (its hosting key), never anyone else. 404 otherwise, as if it weren't here.
 */
export async function answerNewSite(request, env, url) {
  const notHere = () => json({ error: "Not found." }, 404);
  if (request.method !== "POST" || !(await ownMove(env.DB, url.origin))?.done) return notHere();
  const own = await ownIdentity(env.DB);
  const to = own?.state.current;
  if (!own || !to || to.origin === url.origin) return notHere();
  const body = await bodyBytes(request);
  const caller = await checkCall({ method: request.method, url: request.url, headers: request.headers, body },
    { ownOrigin: url.origin, hostingKeyOf: async (person, from, options) => (!options?.again && person === own.person && from === to.origin ? to.hosting : null) });
  if (!caller) return json({ error: "Not signed by the site you've moved to." }, 401);
  const asked = bodyJson(body);
  const db = env.DB;
  if (asked.lists && typeof asked.lists === "object") {
    const after = String(asked.lists.after ?? "");
    const upTo = typeof asked.lists.upTo === "string" ? asked.lists.upTo : null;
    const { results } = await db.prepare(`SELECT id, n, head FROM lists WHERE deleted_at IS NULL AND id > ?1 AND (?2 IS NULL OR id <= ?2)
      ORDER BY id LIMIT ?3`).bind(after, upTo, LISTS_AT_ONCE + 1).all();
    return json({ lists: results.slice(0, LISTS_AT_ONCE).map((r) => ({ id: String(r.id), n: Number(r.n), head: String(r.head) })), more: results.length > LISTS_AT_ONCE });
  }
  if (asked.people && PEOPLE_KINDS.includes(asked.people.kind)) {
    const after = Number(asked.people.after ?? 0) || 0;
    const query = {
      friends: `SELECT rowid AS r, identity AS a, origin AS b, '' AS c FROM connections WHERE ${friendSql()} AND identity IS NOT NULL`,
      groups: "SELECT rowid AS r, identity AS a, origin AS b, '' AS c FROM groups WHERE identity IS NOT NULL AND origin IS NOT NULL",
      guests: "SELECT rowid AS r, item AS a, person AS b, '' AS c FROM item_guests",
      likes: "SELECT rowid AS r, item AS a, person AS b, CAST(liked AS TEXT) AS c FROM likes",
    }[asked.people.kind];
    const { results } = await db.prepare(`SELECT * FROM (${query}) WHERE r > ? ORDER BY r LIMIT ?`).bind(after, PEOPLE_AT_ONCE + 1).all();
    const rows = results.slice(0, PEOPLE_AT_ONCE);
    return json({ rows: rows.map((r) => [String(r.a), String(r.b), String(r.c)]), after: Number(rows.at(-1)?.r ?? after), more: results.length > PEOPLE_AT_ONCE });
  }
  return json({ error: "Not found." }, 404);
}

/** A call to the old site (`mi.from`), signed as the owner by this site. Throws a Refusal if it can't. */
async function askOldSite(env, url, mi, body) {
  const text = JSON.stringify(body);
  const target = `${mi.from}/_p/moved`;
  const headers = await signCall({ method: "POST", url: target, body: text, person: mi.person, from: url.origin, privateKey: (await hostingKey(env)).privateKey });
  const response = await fetch(target, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
    headers: { ...headers, "Content-Type": "application/json" }, body: text }).catch(() => null);
  const data = response?.ok ? await response.json().catch(() => null) : null;
  if (!data || typeof data !== "object") {
    throw new Refusal(`Your old site (${new URL(mi.from).host}) needs to be there, and on afterwrd 2.11.0 or later, until everything's brought over: it's asked what it holds, so an older download can't be taken by mistake. Update it, or try again in a moment.`);
  }
  return data;
}

/**
 * Before the first list is checked: the old site's friends, groups, who each post is for, and likes, kept here
 * (move_people) for Bring everything over to take only those (identityStatements). Nothing in the download proves them.
 */
async function oldSitesPeople(env, url, mi) {
  const db = env.DB;
  await db.prepare("CREATE TABLE IF NOT EXISTS move_people (kind TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, c TEXT NOT NULL, PRIMARY KEY (kind, a, b, c))").run();
  await db.prepare("DELETE FROM move_people").run();
  for (const kind of PEOPLE_KINDS) {
    let after = 0;
    for (let page = 0; page < 20; page++) {
      const data = await askOldSite(env, url, mi, { people: { kind, after } });
      const rows = Array.isArray(data.rows) ? data.rows.filter((r) => Array.isArray(r) && r.length === 3 && r.every((x) => typeof x === "string" && x.length <= 300)) : [];
      for (let i = 0; i < rows.length; i += 500) {
        await db.prepare("INSERT OR IGNORE INTO move_people (kind, a, b, c) SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?)")
          .bind(kind, JSON.stringify(rows.slice(i, i + 500))).run();
      }
      if (!data.more) break;
      after = Number(data.after) || 0;
    }
  }
}

/**
 * Whether the download's lists after `after` (up to `upTo`, or to the end) are exactly the old site's now: the same
 * lists, each as long and ending with the same running fingerprint. A download made before the move took effect there,
 * or an old copy, is shorter somewhere.
 */
async function sameAsOldSite(env, url, mi, after, upTo, lists) {
  const data = await askOldSite(env, url, mi, { lists: { after, upTo } });
  if (data.more || !Array.isArray(data.lists)) return false;
  const theirs = new Map(data.lists.map((l) => [String(l?.id), l]));
  const ours = lists.filter((l) => l.deleted_at === null || l.deleted_at === undefined);
  return theirs.size === ours.length && ours.every((l) => {
    const t = theirs.get(String(l.id));
    return t && Number(t.n) === Number(l.n) && String(t.head) === String(l.head);
  });
}

/**
 * Checks the next lists in the download (after `after`, in id order) as any reader would, against the identity as it
 * was (the old site's hosting key signed them), and works each post's row out again from its list rather than trust
 * the download's. Each list checked is noted (move_checked), with its checkpoints signed by this site's hosting key;
 * Bring everything over takes only lists noted with the same length and running fingerprint. Returns {next}: where to
 * carry on from, or null once every list has been checked; or {problem}.
 */
export async function verifyLists(env, url, mi, after) {
  const db = env.DB;
  await db.prepare("CREATE TABLE IF NOT EXISTS move_checked (list TEXT PRIMARY KEY, n INTEGER NOT NULL, head TEXT NOT NULL, checkpoints TEXT NOT NULL, authored TEXT)").run();
  const { results: lists } = await db.prepare("SELECT id, owner, n, head FROM lists_move WHERE id > ? AND deleted_at IS NULL ORDER BY id LIMIT ?")
    .bind(String(after ?? ""), VERIFY_BATCH).all();
  // What the old site holds, compared first (security review 2026-12 H1, H2).
  if (!after) await oldSitesPeople(env, url, mi);
  const upTo = lists.length === VERIFY_BATCH ? String(lists.at(-1).id) : null;
  if (!(await sameAsOldSite(env, url, mi, String(after ?? ""), upTo, lists))) return { problem: "stale" };
  const key = await hostingKey(env);
  const lookups = lookupsFor(env, mi);
  for (const l of lists) {
    const id = String(l.id), owner = String(l.owner), n = Number(l.n), head = String(l.head);
    const { results: pages } = await db.prepare("SELECT entries FROM list_pages_move WHERE list = ? ORDER BY page").bind(id).all();
    let entries;
    try { entries = pages.flatMap((p) => JSON.parse(String(p.entries))); } catch { return { problem: id }; }
    // The end is this site's own signature on the length and running fingerprint the download gives: the list must
    // add up to exactly that, entry by entry, from the start.
    const signedHead = await signHead(key.privateKey, { host: mi.person, list: id, n, head });
    const checked = await checkList({ host: mi.person, hostingKey: key.publicKey, list: id, rules: makeRules({ host: mi.person, list: id, owner }), entries, signedHead, lookups });
    if (checked.problem || checked.upTo !== n || checked.head !== head || entries.length !== n) return { problem: id };
    const item = await db.prepare("SELECT author, content, audience, type FROM items_move WHERE id = ?").bind(id).first();
    if (item) {
      if (String(item.author) !== owner) return { problem: id };
      // For those its first record says, never more (security review 2026-12 H2): invited if it names an audience.
      const first = entries[0]?.sent ? recordOf(entries[0].sent) : null;
      if (first?.audience && item.audience !== "invited") {
        await db.batch([db.prepare("UPDATE items_move SET audience = 'invited' WHERE id = ?").bind(id), db.prepare("UPDATE lists_move SET invited = 1 WHERE id = ?").bind(id)]);
        item.audience = "invited";
      }
      const guests = item.audience === "invited"
        ? (await db.prepare("SELECT person FROM item_guests_move WHERE item = ?").bind(id).all()).results.map((r) => String(r.person)) : null;
      const w = itemFromList(id, item, entries, guests);
      await db.prepare(`UPDATE items_move SET content = ?, earlier = ?, edited_at = ?, comments = ?, others = ?, author_last = ?,
        changed_at = ?, version = ?, tally = ? WHERE id = ?`)
        .bind(w.content, w.earlier, w.edited_at, w.comments, w.others, w.author_last, now(), w.version, w.tally, id).run();
    }
    const checkpoints = [];
    for (let at = CHECKPOINT; at <= n; at += CHECKPOINT) {
      checkpoints.push({ n: at, signed: JSON.stringify(await signHead(key.privateKey, { host: mi.person, list: id, n: at, head: entries[at - 1].head })) });
    }
    // Others' records on it, indexed again here (sentchecks.js): those deleted or removed with no writer (decision 7).
    const authored = checked.entries.filter((e) => (e.record ? e.record.author !== mi.person : true))
      .map((e) => ({ fp: e.fp, author: e.record?.author ?? null, n: e.n, taken: e.taken }));
    await db.prepare("INSERT OR REPLACE INTO move_checked (list, n, head, checkpoints, authored) VALUES (?, ?, ?, ?, ?)")
      .bind(id, n, head, JSON.stringify(checkpoints), JSON.stringify(authored)).run();
  }
  return { next: lists.length === VERIFY_BATCH ? String(lists.at(-1).id) : null };
}

/**
 * What Bring everything over adds for a move with its identity, in its one transaction (move.js), as SQL statements:
 * fails as a whole if any list wasn't checked as it now is. The owner's identity becomes this site's.
 * @param {{ person: string, chain: { bytes: Uint8Array, sig: any }[], state: any }} mi
 */
export function identityStatements(url, mi) {
  const move = moveOf(mi.state);
  return [
    // Every list that came, checked as it now is (verifyLists): otherwise none of this happens.
    [`SELECT CASE WHEN EXISTS (SELECT 1 FROM lists_move l WHERE l.deleted_at IS NULL AND NOT EXISTS
      (SELECT 1 FROM move_checked c WHERE c.list = l.id AND c.n = l.n AND c.head = l.head)) THEN json('not checked') END`],
    ["INSERT INTO checkpoints (list, n, signed) SELECT c.list, json_extract(j.value, '$.n'), json_extract(j.value, '$.signed') FROM move_checked c, json_each(c.checkpoints) j"],
    [`INSERT OR IGNORE INTO authored (fp, author, list, n, taken) SELECT json_extract(j.value, '$.fp'), json_extract(j.value, '$.author'), c.list,
      json_extract(j.value, '$.n'), json_extract(j.value, '$.taken') FROM move_checked c, json_each(COALESCE(c.authored, '[]')) j`],
    ["INSERT INTO own_identity (id, person, chain, created_at, moving_to, moving_at) VALUES (1, ?, ?, ?, ?, ?)",
      mi.person, JSON.stringify(mi.chain.map(({ bytes, sig }) => ({ bytes: b64url(bytes), sig }))), now(), move?.to ?? null, move?.at ?? null],
    ["DELETE FROM move_in"],
    // Friends, groups, who each post is for and likes: only those the old site says it has (move_people: security
    // review 2026-12 H2). Friends as they were, approved, but never this site itself; and nothing pointing at what didn't come.
    ["DELETE FROM connections WHERE NOT EXISTS (SELECT 1 FROM move_people p WHERE p.kind = 'friends' AND p.a = connections.identity AND p.b = connections.origin)"],
    ["DELETE FROM groups WHERE NOT EXISTS (SELECT 1 FROM move_people p WHERE p.kind = 'groups' AND p.a = groups.identity AND p.b = groups.origin)"],
    ["DELETE FROM item_guests WHERE NOT EXISTS (SELECT 1 FROM move_people p WHERE p.kind = 'guests' AND p.a = item_guests.item AND p.b = item_guests.person)"],
    ["DELETE FROM likes WHERE NOT EXISTS (SELECT 1 FROM move_people p WHERE p.kind = 'likes' AND p.a = likes.item AND p.b = likes.person AND p.c = CAST(likes.liked AS TEXT))"],
    ["DELETE FROM connections WHERE origin = ?", url.origin],
    ["UPDATE connections SET approved_at = COALESCE(approved_at, connected_at, ?), connected_at = COALESCE(connected_at, ?)", now(), now()],
    ["DELETE FROM items WHERE id NOT IN (SELECT id FROM lists WHERE deleted_at IS NULL)"],
    ["DELETE FROM list_pages WHERE list NOT IN (SELECT id FROM lists WHERE deleted_at IS NULL)"],
    // Which post each photo is in decides who may see it: worked out from the posts as signed, never the download's word.
    ["DELETE FROM item_photos"],
    [`INSERT OR IGNORE INTO item_photos (photo, post, position) SELECT json_extract(p.value, '$.item'), i.id, p.key
      FROM items i, json_each(i.content, '$.photos') p WHERE i.type = 'post' AND json_extract(p.value, '$.item') IN (SELECT id FROM items WHERE type = 'photo')`],
    ["DELETE FROM item_guests WHERE item NOT IN (SELECT id FROM items) OR connection_id NOT IN (SELECT id FROM connections)"],
    // Each invitation opens the post to a connection: only ever the one of the person invited.
    ["DELETE FROM item_guests WHERE NOT EXISTS (SELECT 1 FROM connections c WHERE c.id = item_guests.connection_id AND c.identity = item_guests.person)"],
    ["DELETE FROM item_uninvited WHERE item NOT IN (SELECT id FROM lists) OR connection_id NOT IN (SELECT id FROM connections)"],
    // And which file is which photo's: the one whose fingerprint it signed.
    [`UPDATE media SET item_id = NULL WHERE item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM items i
      WHERE i.id = media.item_id AND i.type = 'photo' AND json_extract(i.content, '$.hash') = media.hash)`],
    [`UPDATE media SET item_id = (SELECT i.id FROM items i WHERE i.type = 'photo' AND json_extract(i.content, '$.hash') = media.hash
        AND NOT EXISTS (SELECT 1 FROM media m WHERE m.item_id = i.id) ORDER BY i.id LIMIT 1)
      WHERE source = 'afterwrd' AND item_id IS NULL AND hash IN (SELECT json_extract(i.content, '$.hash') FROM items i WHERE i.type = 'photo'
        AND i.id NOT IN (SELECT item_id FROM media WHERE item_id IS NOT NULL))`],
  ];
}

/**
 * A row of the owner's `sent` (their own records on friends' posts), checked: it must be the record it says, and theirs.
 * @param {Record<string, unknown>} row @param {string} person
 */
export async function sentOk(row, person) {
  try {
    const sent = JSON.parse(String(row.record));
    const bytes = fromB64url(sent.record);
    const record = bytes && decode(bytes);
    return Boolean(record && (await fingerprintOf("record", bytes)) === row.fp && record.author === person && record.host === row.host
      && (record.item ?? row.fp) === row.item && record.kind === row.kind);
  } catch { return false; }
}
