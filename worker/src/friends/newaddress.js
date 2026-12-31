// A friend whose site has moved: called at its new address from now on. Found out when they call from there
// (signed/caller.js), or when their old site says where they've gone, or their identity does (friendpull.js).

/**
 * A friend whose identity has moved to `to` (in effect here: the caller checks), called there from now on. What this
 * site kept from their old site (copies of their posts, with links to its files) goes, and is asked for again at the
 * new address. Not if another friend is already at that address (their new site asked to be friends separately): then
 * both stay, for the owner to sort out. Returns whether it switched.
 * @param {Env} env @param {Row<"connections">} connection @param {string} to
 */
export async function switchConnection(env, connection, to) {
  const taken = await env.DB.prepare("SELECT 1 FROM connections WHERE origin = ? AND id != ?").bind(to, connection.id).first();
  if (taken) return false;
  await env.DB.batch([
    env.DB.prepare(`UPDATE connections SET origin = ?, items_since = NULL, items_checked_at = NULL, avatar_url = NULL, avatar_exp = NULL,
      missing_since = NULL, said_no = 0 WHERE id = ?`).bind(to, connection.id),
    env.DB.prepare("DELETE FROM copies WHERE connection_id = ?").bind(connection.id),
    env.DB.prepare("UPDATE identities SET origin = ? WHERE person = ?").bind(to, connection.identity),
  ]);
  Object.assign(connection, { origin: to, items_since: null, items_checked_at: null, avatar_url: null, avatar_exp: null, missing_since: null, said_no: 0 });
  return true;
}
