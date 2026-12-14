-- A group's pinned posts and albums are never missing, only empty (3d2-19): `groups` made again with both NOT NULL
-- DEFAULT '[]', so the code reads them as the lists they are. A row with none yet (a group not yet refreshed) gets '[]'.
CREATE TABLE groups_new (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    name                TEXT NOT NULL,
    about               TEXT,
    created_at          INTEGER NOT NULL,
    origin              TEXT,
    remote_id           INTEGER,
    host_name           TEXT,                            -- its owner's name
    setup               TEXT,                            -- the setup code of a group's site made here, until it's claimed
    joined_at           INTEGER,
    role                TEXT,
    script              TEXT,                            -- a group's Worker this site made (and its account and database)
    account             TEXT,
    database            TEXT,
    here_anyone         INTEGER NOT NULL DEFAULT 0,      -- in a group's Worker: whether any member may use @here
    identity            TEXT,                            -- the group's identity (none: one started here, not set up)
    items_since         INTEGER,                         -- its posts are copied here as of this (the group's clock)
    items_checked_at    INTEGER,                         -- when its site was last asked (this site's clock)
    closed_at           INTEGER,                         -- when its owner closed it: it goes 30 days after
    closed_by           TEXT,                            -- the members list's `close` (its fingerprint)
    rules               TEXT,                            -- the group's rules, if it has some
    links_asked_at      INTEGER,
    off_home            INTEGER NOT NULL DEFAULT 0,      -- the owner would rather not see its posts on Home
    labels              TEXT,                            -- the labels its admins have set for posts there (JSON list)
    pinned              TEXT NOT NULL DEFAULT '[]',      -- its pinned posts, newest pin first (JSON list of item ids)
    albums              TEXT NOT NULL DEFAULT '[]',      -- on a member's site, its albums: [{id, title, by}]
    members_checked_at  INTEGER                          -- when its members list was last read again (once a day at most)
);
INSERT INTO groups_new (id, name, about, created_at, origin, remote_id, host_name, setup, joined_at, role, script, account,
    database, here_anyone, identity, items_since, items_checked_at, closed_at, closed_by, rules, links_asked_at, off_home,
    labels, pinned, albums, members_checked_at)
  SELECT id, name, about, created_at, origin, remote_id, host_name, setup, joined_at, role, script, account,
    database, here_anyone, identity, items_since, items_checked_at, closed_at, closed_by, rules, links_asked_at, off_home,
    labels, COALESCE(pinned, '[]'), COALESCE(albums, '[]'), members_checked_at FROM groups;
-- Numbering carries on from the highest the old table gave (as 0034 did for connections): a row there for a moment
-- makes the new table's count start after it, so a deleted group's number is never given again.
INSERT INTO groups_new (id, name, created_at)
  SELECT seq, '', 0 FROM sqlite_sequence WHERE name = 'groups' AND seq > (SELECT COALESCE(MAX(id), 0) FROM groups_new);
DELETE FROM groups_new WHERE name = '' AND created_at = 0 AND origin IS NULL AND identity IS NULL;
DROP TABLE groups;
ALTER TABLE groups_new RENAME TO groups;
CREATE UNIQUE INDEX groups_remote ON groups(origin, remote_id);
-- A group's members list, kept by its members' sites (groupjoin.js), goes with the group.
CREATE TRIGGER thread_cache_group_gone AFTER DELETE ON groups WHEN OLD.identity IS NOT NULL BEGIN
    DELETE FROM thread_cache WHERE list = OLD.identity;
END;
