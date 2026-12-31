// Download everything: the owner's whole site as a zip of ActivityStreams documents plus every photo and video,
// built in the browser (public/static/export/main.js) so size and the free plan's limits don't matter. This
// side only hands over rows, a page at a time:
//   GET /_admin/export                         the page
//   GET /_admin/export/rows?table=<t>&after=<n>  up to 1000 rows of one table, after rowid n
//   GET /_admin/export/about                   which site and database version the download comes from
// No private key or anything to do with signing in leaves (public keys and proofs do, and the diary's key locked with
// the recovery code): connections give only who and where, users only names.
// The rows also go into the zip as they are (site/), so another afterwrd site can take them in (move.js).
import pkg from "../../package.json";
import { DATABASE } from "../base/migrate.js";
import { htmlResponse, json, pageData } from "../base/util.js";
import { headerMe } from "../owner/ownerheader.js";
import { exportPage } from "../views/export.js";
import { ownPerson } from "../owner/owner.js";
import { friendSql, groupJoinedSql } from "../copies/predicates.js";

const PAGE = 1000;
/** A post's own columns, as Download everything gives them and a move takes them in. */
const POST_COLUMNS = "id, key, source, created_at, kind, title, text, target_id, group_name, link_url, place_name, "
  + "place_address, latitude, longitude, fbid, edited_at, audience, mentions";

/** The settings that are the owner's own choices: the rest are the site's keys, which stay (move.js settingOk says what each may hold). */
export const MOVING_SETTINGS = ["sections", "friends_see", "profile_hash", "cover_hash", "birthday", "diary_check"];

/**
 * What Download everything gives: each table, its `columns`, and which rows (`where`; all if it doesn't say). `moves`:
 * whether a site it moves to takes it in (move.js), or has it "check only", to check the rest by.
 * To add a table: add it here; if it moves, say in move.js what its values may be (RULES, `longest`) and what they point
 * at (POINTERS); and if people should be able to read it, make a document of it in public/static/export/main.js.
 * @type {Record<string, { columns: string, where?: string, moves?: true | "check only" }>}
 */
export const TABLES = {
  settings: { columns: "key, value", where: `key IN (${MOVING_SETTINGS.map((k) => `'${k}'`).join(", ")})`, moves: true },
  // Photos and albums, made on afterwrd and from the Facebook download (`source` says which), and Facebook's posts.
  albums: { columns: "*", moves: true },
  posts: { columns: POST_COLUMNS, moves: true },
  media: { columns: "*", moves: true },
  // Facebook's record of the owner's life there.
  facebook_people: { columns: "*", moves: true },
  facebook_post_tags: { columns: "*", moves: true },
  facebook_comments: { columns: "*", moves: true },
  facebook_reactions: { columns: "*", moves: true },
  facebook_tagged_photos: { columns: "*", moves: true },
  connections: { columns: "id, origin, name, created_at, connected_at, approved_at, identity", where: friendSql(), moves: true },
  // the owner's signed posts and photos, the lists that prove what happened on them, what they've signed
  // and sent to friends' posts, and their identity (public anyway). No private keys: those never leave a device or site.
  items: { columns: "*", moves: true },
  item_photos: { columns: "*", moves: true },
  // Who's invited to the owner's signed events, and whose invitation was taken back.
  item_guests: { columns: "*", moves: true },
  item_uninvited: { columns: "*", moves: true },
  // The owner's lists of friends, for who sees a post (audiences.js): theirs alone, like the friends on them.
  friend_lists: { columns: "*", moves: true },
  friend_list_members: { columns: "*", moves: true },
  // Likes on the owner's posts and photos, as their friends signed them, and what the owner has liked (likes.js).
  likes: { columns: "*", moves: true },
  liked: { columns: "*", moves: true },
  // The diary's key, locked with the owner's recovery code (diary.js): a site it moves to can't open it without the code.
  // The copies locked with this site's passkeys stay: those passkeys work only here.
  diary_keys: { columns: "kind, credential, wrapped, created_at", where: "kind = 'recovery'", moves: true },
  lists: { columns: "*", moves: true },
  list_pages: { columns: "*", moves: true },
  sent: { columns: "*", moves: true },
  own_identity: { columns: "person, chain" },
  // The browser keys behind everything signed here (public halves, and what allowed them), and the identities of
  // everyone who wrote any of it, so the download can be checked, and a site it moves to can check it (move.js).
  known_delegations: { columns: "*", moves: true },
  identities: { columns: "person, chain, profile", moves: "check only" },
  // Groups: which. No keys (not `setup`, a group's setup code), and not
  // where a group they made has its Worker (script, account, database): a site they move to mustn't take a download's
  // word for what it may update or delete in their Cloudflare account.
  groups: { columns: "id, name, about, created_at, origin, remote_id, host_name, joined_at, role, here_anyone, "
    + "identity, closed_at, closed_by, rules, off_home, labels", where: groupJoinedSql(), moves: true },
  friend_links: { columns: "connection_id, person_name" },
  users: { columns: "id, name" },
};

export async function handleExport(request, env, url, owner) {
  if (request.method !== "GET") return new Response("Not found", { status: 404 });
  if (url.pathname === "/_admin/export") return htmlResponse(exportPage(pageData(env, { me: await headerMe(env.DB, owner) })));
  if (url.pathname === "/_admin/export/about") {
    // signed: how many signed posts and photos it has (move.js).
    const signed = Number((await env.DB.prepare("SELECT COUNT(*) AS n FROM items").first())?.n ?? 0);
    // person: whose identity this site holds. A download that has one moves only with it (move.js, movein.js).
    const person = await ownPerson(env.DB);
    return json({ format: 1, site: url.origin, version: pkg.version, database: DATABASE, tables: Object.keys(TABLES), signed,
      ...(person ? { person } : {}) });
  }
  if (url.pathname === "/_admin/export/rows") {
    const table = url.searchParams.get("table");
    if (!Object.hasOwn(TABLES, table)) return json({ error: "Unknown table." }, 400);
    const { columns, where } = TABLES[table];
    const after = Number.parseInt(url.searchParams.get("after"), 10) || 0;
    const { results } = await env.DB.prepare(`SELECT rowid AS _rowid, ${columns} FROM ${table}
      WHERE rowid > ? ${where ? `AND ${where}` : ""} ORDER BY rowid LIMIT ?`).bind(after, PAGE).all();
    return json({ rows: results, next: results.length === PAGE ? results.at(-1)._rowid : null });
  }
  return new Response("Not found", { status: 404 });
}
