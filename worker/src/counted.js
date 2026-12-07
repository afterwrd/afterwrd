// "Count, then write, in one statement": a limit that holds even when many calls arrive at once. Reading a count and then
// inserting are two steps another call can slip between; one INSERT ... SELECT ... WHERE (count) < limit is not (brief
// §3: limits are checked in the same statement that does the change). This is that statement for the log tables, each of
// which keeps one row per thing a sender did: how many one sender may, and how many all of them together may, in a window.
// Other limits (a table's size, a count of things in a state, a person's likes) have their own shape and keep their own SQL.

/** The log tables, and the column naming the sender in each. Written here, never taken from anything a person sends. */
const LOGS = {
  ask_log: "origin",
  introduce_log: "connection_id",
  passed_on: "origin",
  check_tokens: "connection_id",
  here_log: "member_id",
};

/**
 * Notes one more thing done by `value` (a sender: an address, a connection, a member) in `table`, unless that would be too
 * many: `perKey` is [limit, window seconds] for this sender, `overall` the same for everyone together (null: no limit
 * for all). Rows older than `keep` seconds go, which is never less than a window. Returns the row noted, as `returning` gives
 * it ("at", or "rowid" to take it back out), or null if it was refused.
 * @param {D1Database} db
 * @param {{ table: keyof typeof LOGS, value: string | number, at: number, perKey: [number, number], overall?: [number, number] | null,
 *   keep: number, returning?: "at" | "rowid" }} log
 * @returns {Promise<Record<string, unknown> | null>}
 */
export async function takeLog(db, { table, value, at, perKey, overall = null, keep, returning = "at" }) {
  const column = LOGS[table];
  if (!column) throw new Error(`Not a log table: ${table}`);
  const [perLimit, perWindow] = perKey;
  const all = overall ? ` AND (SELECT COUNT(*) FROM ${table} WHERE at > ?2 - ?5) < ?6` : "";
  const insert = db.prepare(`INSERT INTO ${table} (${column}, at) SELECT ?1, ?2
    WHERE (SELECT COUNT(*) FROM ${table} WHERE ${column} = ?1 AND at > ?2 - ?3) < ?4${all} RETURNING ${returning}`)
    .bind(value, at, perWindow, perLimit, ...(overall ? [overall[1], overall[0]] : []));
  const [, noted] = await db.batch([db.prepare(`DELETE FROM ${table} WHERE at < ?`).bind(at - keep), insert]);
  return /** @type {Record<string, unknown> | undefined} */ (noted.results[0]) ?? null;
}
