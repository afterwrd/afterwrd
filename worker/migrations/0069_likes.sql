-- Likes (likes.js, PROTOCOL.md 7.10): on posts and photos kept here (the owner's, on a person's site; members', on a
-- group's), as their likers signed them, never on the item's list. One per person per item: the newest they signed,
-- `liked` 0 once taken back (kept, so an older like sent again can't bring it back). Shown only to whoever wrote the item.
CREATE TABLE likes (
    item    TEXT NOT NULL,
    person  TEXT NOT NULL,
    liked   INTEGER NOT NULL,
    at      INTEGER NOT NULL,     -- when they signed it, as the record says
    sent    TEXT NOT NULL,        -- the signed record, as sent
    PRIMARY KEY (item, person)
);

-- Each like or unlike record taken here, for as long as one that old would be (an hour): each counts once, so one sent
-- again can't undo a later change of mind, even within the same second.
-- Also how many each person has sent here today: at most LIKES_A_DAY (likes.js).
CREATE TABLE likes_taken (
    fp      TEXT PRIMARY KEY,
    person  TEXT NOT NULL,
    at      INTEGER NOT NULL
);
CREATE INDEX likes_taken_person ON likes_taken(person, at);

-- On a group's site: when someone last liked (or stopped liking) a post or one of its photos, so its writer's site, and
-- nobody else's, is sent it again (groupposts.js ?since). A like never counts as a change for anyone else.
ALTER TABLE items ADD COLUMN likes_changed_at INTEGER;

-- What the owner here has liked on friends' and groups' sites, to show the heart filled in. Theirs alone.
CREATE TABLE liked (
    item  TEXT PRIMARY KEY,
    at    INTEGER NOT NULL
);
