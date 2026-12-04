// In a group's Worker: a count the database moves on itself whenever who's in the group changes (someone in or out, a
// name, an address, an identity), for the members groupObject keeps in memory (groups.js). Keyed on the members list's
// length before, it could keep who was in a moment before a decision, at the list's new length, for good: the list
// takes the record first and the row changes after, and a member moving address changes a row with no record at all
// (security review 2026-12 F5).
//
// A code step, not an .sql file, only because .sql files are split at semicolons (migrate.js) and a trigger's body has
// its own.

/** @param {D1Database} db */
export default async function membersChanged(db) {
  const bump = "BEGIN UPDATE members_changed SET n = n + 1 WHERE id = 1; END";
  return [
    db.prepare("CREATE TABLE members_changed (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL)"),
    db.prepare("INSERT INTO members_changed (id, n) VALUES (1, 0)"),
    db.prepare(`CREATE TRIGGER members_changed_in AFTER INSERT ON group_members ${bump}`),
    db.prepare(`CREATE TRIGGER members_changed_row AFTER UPDATE OF origin, name, identity, approved_at ON group_members ${bump}`),
    db.prepare(`CREATE TRIGGER members_changed_out AFTER DELETE ON group_members ${bump}`),
  ];
}
