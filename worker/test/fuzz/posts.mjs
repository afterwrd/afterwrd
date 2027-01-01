// A hostile friend: every signature is real, and everything signed is theirs to choose. Their posts are kept here by the
// real code and drawn as Home and the post's page draw them. Whatever they sign, no page may fail (a friend who could
// do that would shut the owner out of Home), and none of it may be markup.
import { DatabaseSync } from "node:sqlite";
import { code, finish, fuzz, must, NASTY, NASTY_TEXT, person, spoil } from "./lib.mjs";
const NOW = Math.floor(Date.now() / 1000);
const eve = await person("https://eve.example", NOW);
const raw = new DatabaseSync(":memory:");
const cursor = (rows, rowsWritten = 0) => ({ toArray: () => rows, one: () => rows[0], rowsWritten, rowsRead: rows.length, [Symbol.iterator]: () => rows[Symbol.iterator]() });
const sql = { exec: (q, ...p) => {
  if (!p.length && /;\s*\S/.test(q)) { raw.exec(q); return cursor([]); }
  const s = raw.prepare(q);
  return s.columns().length ? cursor(s.all(...p).map((x) => ({ ...x }))) : cursor([], Number(s.run(...p).changes));
} };
const storage = { sql, transactionSync: (f) => { raw.exec("SAVEPOINT t"); try { const v = f(); raw.exec("RELEASE t"); return v; } catch (e) { raw.exec("ROLLBACK TO t; RELEASE t"); throw e; } } };
const env = { DB: code.local(storage) };
await code.ensureSchema(env);
raw.prepare("INSERT INTO connections (id, name, origin, created_at, connected_at, approved_at, identity) VALUES (1, 'Eve', ?, ?, ?, ?, ?)").run(eve.origin, NOW, NOW, NOW, eve.id);
raw.prepare("INSERT INTO identities (person, origin, chain, origin_checked_at, updated_at) VALUES (?, ?, ?, ?, ?)")
  .run(eve.id, eve.origin, JSON.stringify(eve.chain.map((d) => ({ bytes: code.signed.b64url(d.bytes), sig: d.sig }))), NOW, NOW);
const src = code.friendSource(raw.prepare("SELECT * FROM connections WHERE id = 1").get());
const ctx = { env, db: env.DB, url: new URL("https://ann.example/"), ownerName: "Ann", people: [], friendFaces: new Map(), sections: [], chosen: [], user: { name: "Ann" }, profile: null };
const TIMES = [NOW, NOW, NOW, NOW + 86400 * 365, 2 ** 40, 8.64e12, 8.64e12 + 1, Number.MAX_SAFE_INTEGER, NOW - 400];
const hash = "a".repeat(64);
// Inside tags only: the same words shown as text are harmless. (Quotes are escaped in values, so what's left between
// quotes is a value, and what's outside them is the page's own.)
const markup = (page) => (page.match(/<[^>]*>/g) ?? []).some((tag) => /^<(script|iframe|object|i data)/i.test(tag)
  || /\son\w+\s*=/i.test(tag.replace(/"[^"]*"/g, '""')) || /\s(href|src|action)="\s*(?!https?:|\/|#|\?)[^"]/i.test(tag));
let kept = 0, tried = 0;

await fuzz("friends-post", async (r) => {
  tried++;
  const photo = { item: "p".repeat(43), hash, thumb_hash: hash, width: 10, height: 10, kind: "photo" };
  const content = r.pick([{ text: "Hi @Bob" }, { text: "Look", photos: [photo] }, { text: "?", poll: { options: ["a", "b"], multiple: 0, closes_at: NOW + 1000 } }, { text: "x", labels: ["Walks"], to: eve.id, mentions: [{ name: "Bob", person: eve.id }] }]);
  const post = await eve.write({ kind: "item", host: eve.id }, r.chance(0.5) ? spoil(r, content) : content, NOW);
  const seen = { n: 1, h: "h".repeat(43) };
  const records = [];
  for (let i = r.below(3); i > 0; i--) {
    const edit = await eve.write({ kind: "edit", host: eve.id, item: post.fp, about: post.fp, seen, prev: post.fp }, r.chance(0.6) ? spoil(r, { text: "Changed" }) : { text: "Changed" }, NOW);
    records.push({ sent: edit.sent, taken: r.pick(TIMES) });
  }
  const link = `${eve.origin}/files/${hash}?exp=${NOW + 9e4}&sig=${"s".repeat(43)}`;
  const item = { id: post.fp, sent: post.sent, taken: r.chance(0.9) ? NOW : r.pick(TIMES), content: { photos: [{ ...photo, src: link, thumbSrc: link }] }, records, comments: 1, changed_at: NOW,
    tally: { votes: { [eve.id]: 1 }, ended_at: r.pick([null, ...TIMES]) }, list: { n: 1, head: "h".repeat(43) }, version: post.fp };
  raw.exec("DELETE FROM copies");
  const got = await code.keepFrom(env, src, r.chance(0.3) ? { ...spoil(r, item), id: item.id, sent: item.sent } : item, eve.delegations);
  if (!got) return;
  kept++;
  await env.DB.batch([got.statement]);
  const items = await code.friendItems(env.DB, { limit: 10 });
  // (The whole page has the site's own scripts, so only the card is looked at for markup.)
  const cards = items.map((i) => String(code.friendItemCard(ctx, i))).join("");
  for (const i of items) String(code.friendItemPage(ctx, { item: i, thread: [], list: null, problem: null }));
  must(!markup(cards), "a friend's post became markup");
});
must(process.env.ONCE || kept > tried / 5, `too few posts were kept for this to prove much (${kept} of ${tried})`);

await fuzz("friends-comments", async (r) => {
  const post = "q".repeat(43);
  const entries = [];
  for (let n = 1; n <= 3; n++) {
    const words = r.chance(0.5) ? spoil(r, { text: "Hi" }) : { text: "Hi" };
    entries.push({ n, fp: String(n).repeat(43), taken: r.pick(TIMES), failed: r.chance(0.1),
      r: r.chance(0.1) ? null : { record: { kind: n === 1 ? "item" : n === 3 && r.chance(0.5) ? "edit" : "comment", author: eve.id, item: post, about: "2".repeat(43), mentions: [] }, content: words } });
  }
  const comments = code.thread(entries, { item: post });
  const item = { id: post, author: eve.id, connection: { id: 1, name: "Eve", origin: eve.origin }, text: "", photos: [], mentions: [], labels: [], earlier: [], comments: 2, created_at: NOW, changed_at: NOW };
  code.friendItemPage(ctx, { item, thread: comments, list: { host: eve.id, me: null, seen: { n: 1, h: post }, mine: null }, problem: null }).toString();
});
void NASTY; void NASTY_TEXT;
finish();
