// afterwrd 1's leftovers going (migrations/0075_afterwrd_1_gone.js), on the real migrations up to it in an in-memory
// SQLite database, with a stand-in for the site's photo store:
//   node --no-warnings test/afterwrd1gone.mjs   (after test/quick.sh has built $OUT/bundle.mjs)
// - the owner's afterwrd 1 posts go, and the photos of those never brought over, with their files unless something
//   else still uses them (a Facebook photo, or one brought over); Facebook's posts and photos stay;
// - a group's photos from before go, with their files unless a signed post uses them;
// - every afterwrd 1 table and column goes, and the settings that tracked bringing things over;
// - groups from afterwrd 1 someone else ran go with their copies and notices; one the owner started, or any group with
//   an identity, stays.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const { afterwrd1Gone } = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);
const worker = fileURLToPath(new URL("..", import.meta.url));
const db = new DatabaseSync(":memory:");
const statements = (sql) => sql.split("\n").map((line) => line.replace(/--.*$/, "")).join("\n").split(";").map((s) => s.trim()).filter(Boolean);
const prepared = (sql, params = []) => ({ sql, params, bind: (...values) => prepared(sql, values),
  all: async () => ({ results: db.prepare(sql).all(...params) }), first: async () => db.prepare(sql).get(...params) ?? null,
  run: async () => db.prepare(sql).run(...params) });
const d1 = { prepare: (sql) => prepared(sql), batch: async (list) => list.map((s) => db.prepare(s.sql).run(...s.params)) };
for (const file of readdirSync(`${worker}migrations`).sort()) {
  if (file.startsWith("0075")) break;
  if (file.endsWith(".sql")) for (const s of statements(readFileSync(`${worker}migrations/${file}`, "utf8"))) db.exec(s);
  else if (file.endsWith(".js")) {
    const { default: migration } = await import(pathToFileURL(`${worker}migrations/${file}`).href);
    for (const s of await migration(d1)) db.prepare(s.sql).run(...s.params);
  }
}

const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };
const h = (c) => c.repeat(64);
const run = (sql, ...params) => db.prepare(sql).run(...params);
const one = (sql, ...params) => db.prepare(sql).get(...params);

// A person's site, as afterwrd 1 left it: a Facebook post and photo, a post written on afterwrd 1 with two photos never
// brought over (one sharing its file with the Facebook photo), one photo brought over, and what went with them.
run("INSERT INTO posts (id, key, source, created_at, text) VALUES (1, 'post-1-aaaaaaaa', 'facebook', 100, 'From Facebook')");
run("INSERT INTO posts (id, key, source, created_at, text) VALUES (2, 'post-2-bbbbbbbb', 'afterwrd', 200, 'Written on afterwrd 1')");
run("INSERT INTO media (id, source, path, kind, post_id, hash, thumb_hash) VALUES (1, 'facebook', 'f.jpg', 'photo', 1, ?, ?)", h("a"), h("b"));
run("INSERT INTO media (id, source, path, kind, post_id, hash, thumb_hash) VALUES (2, 'afterwrd', 'x.jpg', 'photo', 2, ?, ?)", h("c"), h("d"));
run("INSERT INTO media (id, source, path, kind, post_id, hash, thumb_hash) VALUES (3, 'afterwrd', 'y.jpg', 'photo', 2, ?, ?)", h("a"), h("e"));
run("INSERT INTO media (id, source, path, kind, item_id, hash, thumb_hash) VALUES (4, 'afterwrd', 'z.jpg', 'photo', ?, ?, ?)", "i".repeat(43), h("f"), h("1"));
run("INSERT INTO comments (target, author_name, text, created_at) VALUES ('post-2-bbbbbbbb', 'Bob', 'Nice', 210)");
run("INSERT INTO items (id, author, type, content, created_at, author_last, changed_at, before_until) VALUES (?, 'p', 'post', '{}', 1, 'p', 1, 5)", "i".repeat(43));
// A group's photos from before: one whose file a signed post uses too, one nothing else does.
run("INSERT INTO group_photos (post_id, hash, thumb_hash, width, height, size) VALUES (1, ?, ?, 1, 1, 10)", h("f"), h("1"));
run("INSERT INTO group_photos (post_id, hash, thumb_hash, width, height, size) VALUES (2, ?, ?, 1, 1, 10)", h("2"), h("3"));
// Groups: one from afterwrd 1 someone else ran, never come over; one the owner started, not finished; one signed.
run("INSERT INTO groups (id, name, created_at, origin, remote_id, role, joined_at) VALUES (1, 'Old', 1, 'https://old.example', 1, 'member', 1)");
run("INSERT INTO groups (id, name, created_at, origin, remote_id, role, joined_at, script) VALUES (2, 'Mine', 1, 'https://mine.example', 1, 'owner', 1, 'mine')");
run("INSERT INTO groups (id, name, created_at, origin, remote_id, role, joined_at, identity) VALUES (3, 'Signed', 1, 'https://new.example', 1, 'member', 1, ?)", "g".repeat(43));
run("INSERT INTO copies (id, group_id, author, record, content, created_at, changed_at) VALUES ('c1', 1, 'a', '{}', '{}', 1, 1)");
run("INSERT INTO copies (id, group_id, author, record, content, created_at, changed_at) VALUES ('c3', 3, 'a', '{}', '{}', 1, 1)");
run("INSERT INTO notices (kind, fp, item, target, created_at, group_id) VALUES ('comment', 'f1', 'c1', 'c1', 1, 1)");
run("INSERT OR REPLACE INTO settings (key, value) VALUES ('crossover_at', '1'), ('group_brought_at', '1'), ('sections', '[]')");

// The photo store, standing in: what's asked to go.
const removed = new Set();
const env = { DB: d1, OUTBOX_KEY: "k", MEDIA: { idFromName: (n) => n, get: () => ({ remove: async (key, hashes) => { for (const x of hashes) removed.add(x); return true; } }) } };
for (const s of await afterwrd1Gone(d1, env)) db.prepare(s.sql).run(...s.params);

const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
const old = ["before_comments", "brought", "comments", "comment_versions", "comments_elsewhere", "comments_elsewhere_versions", "polls",
  "poll_votes", "events", "event_answers", "post_audience", "post_versions", "group_mine", "group_mine_versions", "group_posts",
  "group_post_versions", "group_comments", "group_comment_versions", "group_photos", "group_polls", "group_poll_votes", "group_events",
  "group_answers", "group_event_skips", "group_members_before"];
check("every afterwrd 1 table is gone", old.every((t) => !tables.has(t)), old.filter((t) => tables.has(t)).join(", "));
const columns = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
check("…and its columns", !columns("items").includes("before_until") && !columns("groups").includes("brought_at") && !columns("groups").includes("before_asked_at"));
check("…and the settings that tracked bringing things over, and nothing else", !one("SELECT 1 FROM settings WHERE key IN ('crossover_at', 'group_brought_at')")
  && Boolean(one("SELECT 1 FROM settings WHERE key = 'sections'")));
check("the afterwrd 1 post goes, and Facebook's stays", db.prepare("SELECT key FROM posts").all().map((r) => r.key).join() === "post-1-aaaaaaaa");
check("its photos never brought over go; Facebook's photo and the one brought over stay", db.prepare("SELECT id FROM media ORDER BY id").all().map((r) => r.id).join() === "1,4");
check("files nothing uses any more go: those photos' own, and the group's old one",
  ["c", "d", "e", "2", "3"].every((c) => removed.has(h(c))), [...removed].map((x) => x[0]).join(""));
check("…but not a file Facebook's photo shares, or one a signed post uses", !["a", "b", "f", "1"].some((c) => removed.has(h(c))));
check("a group from afterwrd 1 someone else ran goes, with its copies and notices",
  !one("SELECT 1 FROM groups WHERE id = 1") && !one("SELECT 1 FROM copies WHERE group_id = 1") && !one("SELECT 1 FROM notices WHERE group_id = 1"));
check("…while one the owner started, and a signed one with its copies, stay", Boolean(one("SELECT 1 FROM groups WHERE id = 2"))
  && Boolean(one("SELECT 1 FROM groups WHERE id = 3")) && Boolean(one("SELECT 1 FROM copies WHERE id = 'c3'")));
check("the signed post stays, as it was", one("SELECT created_at FROM items")?.created_at === 1);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
