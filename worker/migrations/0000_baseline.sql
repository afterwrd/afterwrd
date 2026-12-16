-- afterwrd's database as every release from 2.11.0 to 2.14 left it: the 87 migrations from 0001_schema.sql to
-- 0087_allowance_writes.sql, folded into one in 3.0.0. A new site's database starts from this; a site that already
-- had all 87 is the same, and src/base/migrate.js knows their names (FOLDED), so it starts from here without running this.
-- How each table came to be as it is: the migrations, in git history before 3.0.0 (git log -- worker/migrations).
--
-- Statements are split as src/base/statements.js splits them: at semicolons, outside a trigger's BEGIN … END.

-- One row: only the owner signs in.
CREATE TABLE users (
    id                INTEGER PRIMARY KEY,
    name              TEXT NOT NULL,
    created_at        INTEGER NOT NULL,
    activity_seen_at  INTEGER                            -- when Notifications was last opened
);

-- One-time links that add a passkey for the owner on a device (from setup, Your devices or the terminal).
CREATE TABLE device_links (
    token_hash  TEXT PRIMARY KEY,                        -- SHA-256 of the link's token; the token itself isn't kept
    user_id     INTEGER NOT NULL REFERENCES users(id),
    expires_at  INTEGER NOT NULL,
    used_at     INTEGER
);

CREATE TABLE credentials (
    id            TEXT PRIMARY KEY,                      -- base64url credential ID
    user_id       INTEGER NOT NULL REFERENCES users(id),
    public_key    TEXT NOT NULL,                         -- base64url COSE key
    counter       INTEGER NOT NULL,
    transports    TEXT NOT NULL,                         -- JSON array
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER
);
CREATE INDEX credentials_user ON credentials(user_id);

CREATE TABLE sessions (
    token_hash     TEXT PRIMARY KEY,
    user_id        INTEGER NOT NULL REFERENCES users(id),
    expires_at     INTEGER NOT NULL,
    -- the passkey that began it: removing the passkey ends the session
    credential_id  TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Sign-in challenges already used, so none can be replayed.
CREATE TABLE used_challenges (
    challenge   TEXT PRIMARY KEY,
    expires_at  INTEGER NOT NULL
);

-- The site's own keys (challenge_key, media_key: made on first use) and choices (sections, profile_hash, ...).
CREATE TABLE settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
);

-- The people, comments, reactions and tagged photos in the owner's Facebook download (archive/, import/).
-- The people, comments, reactions and tagged photos in the owner's Facebook download (archive/, import/).
-- The people, comments, reactions and tagged photos in the owner's Facebook download (archive/, import/).
CREATE TABLE facebook_people (
    id                INTEGER PRIMARY KEY,
    name              TEXT NOT NULL,
    is_me             INTEGER NOT NULL DEFAULT 0,
    friend_since      INTEGER,
    unfriended_at     INTEGER,
    profile_media_id  INTEGER,
    cover_media_id    INTEGER
);
CREATE INDEX facebook_people_me ON facebook_people(is_me);

CREATE TABLE facebook_post_tags (
    post_id    INTEGER NOT NULL,
    person_id  INTEGER NOT NULL,
    PRIMARY KEY (post_id, person_id)
);

CREATE TABLE facebook_comments (
    id               INTEGER PRIMARY KEY,
    created_at       INTEGER NOT NULL,
    author_id        INTEGER,
    action           TEXT NOT NULL,
    target_owner_id  INTEGER,
    target_kind      TEXT,
    group_name       TEXT,
    text             TEXT,
    link_url         TEXT,
    title            TEXT
);
CREATE INDEX facebook_comments_owner ON facebook_comments(target_owner_id);
CREATE INDEX facebook_comments_created ON facebook_comments(created_at);

CREATE TABLE facebook_reactions (
    id               INTEGER PRIMARY KEY,
    created_at       INTEGER NOT NULL,
    reaction         TEXT NOT NULL,
    target_owner_id  INTEGER,
    target_kind      TEXT,
    group_name       TEXT,
    url              TEXT,
    fbid             TEXT,
    title            TEXT
);
CREATE INDEX facebook_reactions_owner ON facebook_reactions(target_owner_id);
CREATE INDEX facebook_reactions_created ON facebook_reactions(created_at);

CREATE TABLE facebook_tagged_photos (
    id          INTEGER PRIMARY KEY,
    created_at  INTEGER NOT NULL,
    owner_id    INTEGER,
    url         TEXT,
    fbid        TEXT
);
CREATE INDEX facebook_tagged_owner ON facebook_tagged_photos(owner_id);

-- One-time Connect links; with person_name, made by "Invite" on Friends for someone in the Facebook download.
CREATE TABLE connect_links (
    token_hash   TEXT PRIMARY KEY,
    expires_at   INTEGER NOT NULL,
    used_at      INTEGER,
    person_name  TEXT,
    created_at   INTEGER
);

-- Which person in the Facebook download a friend is (person_name NULL: "not anyone there", so stop suggesting).
CREATE TABLE friend_links (
    connection_id  INTEGER PRIMARY KEY,
    person_name    TEXT,
    created_at     INTEGER NOT NULL
);

-- Invite links: one at a time, usable by anyone it's sent to until it expires (each use is only a request), up to a
-- number of requests, so a passed-on link can't keep the group busy.
CREATE TABLE group_links (
    token_hash  TEXT PRIMARY KEY,
    group_id    INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    requests    INTEGER NOT NULL DEFAULT 0
);

-- Introductions the owner's friends have made: connection_id (the friend who made it) thinks the owner should meet
-- the person at origin. Kept until the owner asks, is asked, or dismisses it, or that friend is removed.
CREATE TABLE introductions (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id  INTEGER NOT NULL,
    origin         TEXT NOT NULL,
    name           TEXT NOT NULL,                        -- their name, as the introducing friend's site has it
    note           TEXT,                                 -- a line from the friend, if they wrote one
    created_at     INTEGER NOT NULL,
    asked          INTEGER,
    -- An introduction the owner put away is kept, marked, for its 60 days, so the same one can't be sent again the
    -- next day (connect.js receiveIntroduction; security review 2026-12 C2).
    dismissed_at   INTEGER,
    UNIQUE (connection_id, origin)
);

-- Sites whose request without a link the owner declined: they can't ask again that way (the owner still can).
CREATE TABLE declined_asks (
    origin       TEXT PRIMARY KEY,
    declined_at  INTEGER NOT NULL
);

-- Requests without a link that had a reason, to cap how often (each makes this site call the asker), overall and
-- from any one site.
CREATE TABLE ask_log (
    at      INTEGER NOT NULL,
    origin  TEXT NOT NULL
);
CREATE INDEX ask_log_at ON ask_log(at);

-- Who was in each of the owner's groups when this site last asked it, so a request naming a group doesn't make this
-- site call the group every time: a member found here counts for 10 minutes; asked again after a minute at most.
CREATE TABLE group_member_cache (
    group_id    INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,                           -- the group's name, as it said
    origins     TEXT NOT NULL,                           -- JSON list of members' sites (let in)
    checked_at  INTEGER NOT NULL
);

-- Checks of this site: a friend's site saying it checked this one and found it exactly the published
-- afterwrd (POST /_peer/checked, checks.js), or the owner saying they checked it themselves. A check is a snapshot,
-- so only the newest is shown (on Update), and once there is one, Home stops suggesting a check. The newest few kept.
CREATE TABLE checked (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    -- the friend whose site checked it; NULL: the owner checked it themselves
    connection_id  INTEGER,
    name           TEXT,                                 -- that friend's name at the time
    version        TEXT,                                 -- the afterwrd release it matched (a friend's check only)
    checked_at     INTEGER NOT NULL,
    -- A friend's check of this site that found something: what it found (JSON list of words). NULL: it passed.
    problems       TEXT
);

-- The owner's phones and computers that said yes to notifications about messages (src/owner/push.js, src/owner/webpush.js): each
-- one's address at its push service (Apple's, Google's, Mozilla's, Microsoft's) and the keys to encrypt for it.
CREATE TABLE push_devices (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint       TEXT NOT NULL UNIQUE,
    p256dh         TEXT NOT NULL,
    auth           TEXT NOT NULL,
    name           TEXT NOT NULL,                        -- "Android (home screen)", as the device said when it said yes
    preview        INTEGER NOT NULL DEFAULT 1,           -- 1: show the message on the lock screen, 0: only who it's from
    -- the passkey signed in when it said yes: removing that passkey removes it
    credential_id  TEXT,
    session_hash   TEXT,                                 -- and the session: signing out there removes it
    created_at     INTEGER NOT NULL,
    seen_at        INTEGER,                              -- when the owner said, on Home, that adding it was them
    last_ok_at     INTEGER,                              -- when a notification last reached its push service
    -- Each phone or computer with notifications on says whether mentions buzz it too (1) or only events (0).
    mentions       INTEGER NOT NULL DEFAULT 1
);

-- Posts, photos and albums: the owner's Facebook download (source 'facebook'). Signed posts are items.
CREATE TABLE posts (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    key            TEXT NOT NULL UNIQUE,
    source         TEXT NOT NULL CHECK (source IN ('afterwrd', 'facebook')),
    created_at     INTEGER NOT NULL,
    kind           TEXT,
    title          TEXT,
    text           TEXT,
    target_id      INTEGER,
    group_name     TEXT,
    link_url       TEXT,
    place_name     TEXT,
    place_address  TEXT,
    latitude       REAL,
    longitude      REAL,
    fbid           TEXT,
    -- The owner's posts: when they were last changed, and what they said before.
    edited_at      INTEGER,
    -- All friends, or only those listed (post_audience, gone since). Facebook's posts are always
    -- 'friends': whether friends see them at all is up to the sections the owner shares (share.js).
    audience       TEXT NOT NULL DEFAULT 'friends' CHECK (audience IN ('friends', 'chosen')),
    -- Mentions (docs/mentions-plan.md): @Name in a post or comment tells that person, and @here in a group tells
    -- everyone in it. Each post and comment keeps who it mentions, as JSON [{ "name": "Ann Example", "origin":
    -- "https://…" }] (origin "here" for @here in a group); only names in that list are shown as mentions.
    mentions       TEXT
);
CREATE INDEX posts_created ON posts(created_at);
CREATE INDEX posts_source ON posts(source, created_at);
CREATE INDEX posts_target ON posts(target_id);
CREATE INDEX posts_day ON posts(strftime('%m-%d', created_at, 'unixepoch'), created_at);

CREATE TABLE media (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    source       TEXT NOT NULL CHECK (source IN ('afterwrd', 'facebook')),
    path         TEXT NOT NULL,
    kind         TEXT NOT NULL,
    created_at   INTEGER,
    taken_at     INTEGER,
    width        INTEGER,
    height       INTEGER,
    description  TEXT,
    latitude     REAL,
    longitude    REAL,
    album_id     INTEGER,
    post_id      INTEGER,
    comment_id   INTEGER,
    hash         TEXT,
    thumb_hash   TEXT,
    size         INTEGER,
    type         TEXT,
    -- Each photo in a signed post is an item of its own (with its own comments), and the post lists them. Its file is
    -- a media row (photos.js), marked with the photo's item, and item_photos says which post it's in, and
    -- where.
    item_id      TEXT
);
CREATE INDEX media_album ON media(album_id);
CREATE INDEX media_post ON media(post_id);
CREATE INDEX media_comment ON media(comment_id);
CREATE INDEX media_hash ON media(hash);
CREATE INDEX media_loose ON media(kind, COALESCE(created_at, 0), id) WHERE album_id IS NULL AND source = 'facebook' AND hash IS NOT NULL;
CREATE INDEX media_album_order ON media(album_id, COALESCE(created_at, 0), id) WHERE hash IS NOT NULL;

CREATE TABLE albums (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    source          TEXT NOT NULL CHECK (source IN ('afterwrd', 'facebook')),
    name            TEXT NOT NULL,
    description     TEXT,
    created_at      INTEGER,
    last_modified   INTEGER,
    cover_media_id  INTEGER,
    role            TEXT CHECK (role IN ('posts', 'profile', 'cover'))
);
CREATE UNIQUE INDEX albums_role ON albums(role) WHERE role IS NOT NULL;

-- Each version of afterwrd this site has run, noted by the version itself when it first starts (src/base/migrate.js):
-- when, and the version before it (NULL for the first noted). The
-- Update page lists them. If an update goes wrong, this says when, which is what a database restore (D1 Time Travel)
-- needs: see docs/recovery.md.
CREATE TABLE updates (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    version       TEXT NOT NULL,
    from_version  TEXT,
    at            INTEGER NOT NULL
);

-- On the checking site: what it found each time it checked a friend's site (the newest few for each).
CREATE TABLE friend_checks (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id  INTEGER NOT NULL,                     -- the friend whose site was checked
    checked_at     INTEGER NOT NULL,
    verdict        TEXT NOT NULL,                        -- 'all good', 'needs a look' or 'couldn''t check'
    -- what was found (JSON, as checks.js checkSite, plus the uploads looked at)
    result         TEXT,
    seen_at        INTEGER                               -- when the owner put it away on Home
);
CREATE INDEX friend_checks_connection ON friend_checks(connection_id, id);

-- On the site checked: when friends' sites were handed a token (for the limits), newest two days.
CREATE TABLE check_tokens (
    connection_id  INTEGER NOT NULL,
    at             INTEGER NOT NULL
);
CREATE INDEX check_tokens_at ON check_tokens(connection_id, at);

-- On the checking site: friends' sites that were just updated and asked to be checked soon.
CREATE TABLE check_soon (
    connection_id  INTEGER PRIMARY KEY,
    at             INTEGER NOT NULL
);

-- In a group's Worker: each @here used, for its limits (a few a day each, and for the group).
CREATE TABLE here_log (
    member_id  INTEGER NOT NULL,
    at         INTEGER NOT NULL
);
CREATE INDEX here_log_at ON here_log(at);

-- The owner's identity: one row once they've set up signing (a recovery code, then one passkey prompt).
CREATE TABLE own_identity (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    -- the owner's id: the fingerprint of their first identity document
    person      TEXT NOT NULL,
    -- JSON [{bytes, sig}]: every identity document, oldest first (bytes in base64url)
    chain       TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    -- The owner's own profile, signed in the background by a browser that signs for them (keys.js): their name, for
    -- sites that may see it. Re-signed whenever the name changes or the browser key it was signed with runs out.
    profile     TEXT,
    -- A change of address the owner has signed, waiting or done: where to, and from when (by this site's clock). On
    -- the old site, once that's passed, friends' calls are told where the owner has gone, and nothing new is taken.
    moving_to   TEXT,
    moving_at   INTEGER
);

-- When this site first saw each identity document: a slow change takes effect 7 days after that, never after a time
-- written in it (src/signed/identitychain.js).
CREATE TABLE identity_seen (
    fp            TEXT PRIMARY KEY,
    first_seen    INTEGER NOT NULL,
    -- Other people's identity changes wait for their own site to confirm them (security review 2026-11 M1;
    -- identities.js confirmFrom): when it said a slow change had taken effect there. 0 for a document this site saw
    -- before it asked, which settles by its 7 days, as it did then. NULL: not confirmed.
    confirmed_at  INTEGER
);

-- Browser keys allowed to sign for the owner: one per browser, for 30 days from signing in. Everything a browser
-- signs goes out through this site, which only passes on what a key listed here signed, so signing out (or removing
-- the passkey) ends a key at once, here, even though its delegation would still check elsewhere until it expires.
CREATE TABLE delegations (
    key            TEXT PRIMARY KEY,                     -- the browser key, base64url
    bytes          TEXT NOT NULL,                        -- the delegation, base64url, exactly as signed
    proof          TEXT NOT NULL,                        -- JSON: the passkey's proof (identitychain.js PasskeyProof)
    credential_id  TEXT NOT NULL,                        -- the passkey that signed it
    session_hash   TEXT,                                 -- the session it came with
    expires_at     INTEGER NOT NULL,
    created_at     INTEGER NOT NULL
);
CREATE INDEX delegations_session ON delegations(session_hash);
CREATE INDEX delegations_credential ON delegations(credential_id);

-- Other people's identities (src/signed/identities.js), learnt as this site meets them: from their own site's
-- /.well-known/afterwrd, or passed along by a site that holds something they wrote. When this site first saw each of
-- their documents is in identity_seen, as for the owner's own.
CREATE TABLE identities (
    person             TEXT PRIMARY KEY,                 -- their id: the fingerprint of their first identity document
    origin             TEXT NOT NULL,                    -- their site's address, as their identity says now
    chain              TEXT NOT NULL,                    -- JSON [{bytes, sig}], oldest first (bytes in base64url)
    -- when this site last fetched their identity from that address itself
    origin_checked_at  INTEGER,
    profile            TEXT,                             -- JSON: their signed profile (name), as they or a host sent it
    updated_at         INTEGER NOT NULL,
    -- The same for other people, as this site reads their identity: a friend's site whose identity has moved is called
    -- at its new address from then (calls.js), and Home says they're moving meanwhile.
    moving_to          TEXT,
    moving_at          INTEGER,
    -- When this site last asked someone's site about a change of theirs that's waiting here (confirmLater): hourly at
    -- most.
    confirm_asked_at   INTEGER,
    -- People a friend's or group's site had this one learn (identities.js learnPeopleIn), and who brought them, so
    -- they can be forgotten once nothing here needs them (forgetPeople), and how many each friend or group has brought
    -- in all, so one that makes people up can't have this site keep thousands more every day (security review 2026-12
    -- 3m-2).
    brought_at         INTEGER
);
CREATE INDEX identities_origin ON identities(origin);
CREATE INDEX identities_moving ON identities(moving_to);
CREATE INDEX identities_updated ON identities(updated_at);

-- Lists (src/signed/lists.js, src/signed/listhost.js): every item this site hosts has a numbered list of signed records,
-- with a running fingerprint this site signs. Entries are kept 50 to a row, so reading a long list is a few rows, not
-- one per entry (rows read and written are what the free plan counts).
CREATE TABLE lists (
    id          TEXT PRIMARY KEY,                        -- the item's id (the fingerprint of the record that made it)
    owner       TEXT NOT NULL,                           -- the item's writer: who may change, close and remove on it
    n           INTEGER NOT NULL,                        -- entries so far
    head        TEXT NOT NULL,                           -- the running fingerprint at n
    created_at  INTEGER NOT NULL,
    -- its owner deleted it: everything on it goes, and this row stays, so the same item can't be put back (with old
    -- comments) under its old id
    deleted_at  INTEGER,
    -- Lists of items only those invited may see (an event on a person's site: items.audience 'invited'), marked so
    -- that once one is deleted, only its guests hear it's gone (friendhost.js GET /_p/items `gone`), from
    -- item_uninvited: the rest of the owner's friends never learn it existed.
    invited     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX lists_deleted ON lists(deleted_at) WHERE deleted_at IS NOT NULL;

CREATE TABLE list_pages (
    list     TEXT NOT NULL,
    page     INTEGER NOT NULL,                           -- entries 50 * page + 1 to 50 * (page + 1)
    entries  TEXT NOT NULL,                              -- JSON [{n, fp, taken, head, sent?, by_host?}]
    PRIMARY KEY (list, page)
);

-- The signed head every 500 entries, so a new reader of a long list starts from the nearest one.
CREATE TABLE checkpoints (
    list     TEXT NOT NULL,
    n        INTEGER NOT NULL,
    signed   TEXT NOT NULL,                              -- JSON {bytes, sig}
    PRIMARY KEY (list, n)
);

-- Writers' browser keys, as their sites sent them along with records here: passed on to readers with the records.
CREATE TABLE known_delegations (
    key         TEXT PRIMARY KEY,
    person      TEXT NOT NULL,
    bytes       TEXT NOT NULL,
    proof       TEXT NOT NULL,
    expires_at  INTEGER NOT NULL,
    learnt_at   INTEGER
);
CREATE INDEX known_delegations_learnt ON known_delegations(learnt_at);

-- Items (src/posts/items.js): one row for each post (later, each photo, poll and event) this site hosts, as
-- its pages show it. What happened to it, and what proves it, is its list (lists, list_pages): this row is worked out
-- again from that list after every record, so pages read one row an item, and a thread only when it's opened.
CREATE TABLE items (
    -- the item's id: its list's (the fingerprint of the record that made it)
    id                TEXT PRIMARY KEY,
    author            TEXT NOT NULL,                     -- who wrote it (a person id)
    type              TEXT NOT NULL,                     -- 'post' or 'photo'
    content           TEXT NOT NULL,                     -- JSON: what it says now ({type, text, photos}), after any edit
    -- JSON [{text, replaced_at}]: what its words said before, oldest first
    earlier           TEXT,
    created_at        INTEGER NOT NULL,                  -- when this site took it
    edited_at         INTEGER,
    -- comments that can be seen: whether it shows "Comments" or "Comment"
    comments          INTEGER NOT NULL DEFAULT 0,
    -- entries by anyone but its writer: once there are any, its words stay
    others            INTEGER NOT NULL DEFAULT 0,
    -- its writer's newest record on it (what their next one follows: lists.js prev)
    author_last       TEXT NOT NULL,
    changed_at        INTEGER NOT NULL,                  -- when any of that last changed
    tally             TEXT,                              -- JSON: a poll's votes, or an event's answers, by person
    audience          TEXT NOT NULL DEFAULT 'friends',   -- 'friends', or 'invited' (item_guests)
    version           TEXT,                              -- what votes and answers must name: the item, or the
    comments_off_at   INTEGER,
    -- On the owner's own posts, for them alone: "Only you", or the list's name as it was when posted (null: friends
    -- picked one by one, or everyone), and which list it came from (null once that list is deleted).
    audience_label    TEXT,
    audience_list     INTEGER,
    -- On a group's site: when someone last liked (or stopped liking) a post or one of its photos, so its writer's
    -- site, and nobody else's, is sent it again (groupposts.js ?since). A like never counts as a change for anyone
    -- else.
    likes_changed_at  INTEGER
);
CREATE INDEX items_created ON items(created_at);
CREATE INDEX items_changed ON items(changed_at);
CREATE INDEX items_album ON items (json_extract(content, '$.album')) WHERE json_extract(content, '$.album') IS NOT NULL;
CREATE INDEX items_likes ON items(author, likes_changed_at) WHERE likes_changed_at IS NOT NULL;

CREATE TABLE item_photos (
    photo     TEXT PRIMARY KEY,                          -- the photo's item id
    post      TEXT NOT NULL,                             -- the post's item id
    position  INTEGER NOT NULL                           -- its place among the post's photos, from 0
);
CREATE INDEX item_photos_post ON item_photos(post, position);

-- What this site's owner has signed and sent to friends' posts (comments, edits, deletes), with the host's receipt:
-- their own record of what they said, kept when a host loses or changes it (docs/signed-conversations.md, "Your own
-- record"). The words go when the owner deletes them.
CREATE TABLE sent (
    fp          TEXT PRIMARY KEY,                        -- the record's fingerprint
    host        TEXT NOT NULL,                           -- the friend's identity
    item        TEXT NOT NULL,
    kind        TEXT NOT NULL,
    record      TEXT NOT NULL,                           -- JSON: as sent ({record, sig, content?, salt?})
    receipt     TEXT,                                    -- JSON: the host's signed head when it took it
    created_at  INTEGER NOT NULL,
    state       TEXT,
    removed_by  TEXT,
    next_at     INTEGER,
    checked_at  INTEGER
);
CREATE INDEX sent_item ON sent(item);
CREATE INDEX sent_due ON sent(next_at) WHERE next_at IS NOT NULL;

-- Who's invited to one of the owner's events: the record says only how many and a salted fingerprint of who.
CREATE TABLE item_guests (
    item           TEXT NOT NULL,
    connection_id  INTEGER NOT NULL,
    person         TEXT NOT NULL,                        -- their identity, as the record's fingerprint was made from
    added_at       INTEGER NOT NULL,
    -- what became of the invitation: delivered, refused, unreachable
    delivery       TEXT,
    PRIMARY KEY (item, connection_id)
);
CREATE INDEX item_guests_connection ON item_guests(connection_id);

-- Invitations taken back, so that friend's site is told it may no longer see the event (friendhost.js since), and
-- nobody else learns it exists.
CREATE TABLE item_uninvited (
    item           TEXT NOT NULL,
    connection_id  INTEGER NOT NULL,
    at             INTEGER NOT NULL,
    PRIMARY KEY (item, connection_id)
);

-- Friends, without the passwords they called each other with (their_key, key_hash) or the old feed's bookkeeping.
-- key_hash is UNIQUE, which SQLite can't drop from a table, so the table is made again. Ids are never reused
-- (AUTOINCREMENT): the new table carries on from the highest the old one ever gave, so nothing kept about a friend
-- who's gone can attach to someone new.
CREATE TABLE connections (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    origin            TEXT NOT NULL UNIQUE,              -- https://their-site
    name              TEXT NOT NULL,                     -- their owner's name, as their signed profile said
    identity          TEXT,                              -- their identity: the person id their site signs for
    created_at        INTEGER NOT NULL,
    connected_at      INTEGER,                           -- when asking finished
    approved_at       INTEGER,                           -- when the owner approved them (nothing's shared before)
    invited_as        TEXT,                              -- the person in the Facebook download the link was made for
    -- Why a request without a link came: 'group' (via_name: the group) or 'introduction' (via_name: who introduced
    -- them).
    via_kind          TEXT,
    via_name          TEXT,
    avatar_url        TEXT,                              -- their picture, as their site last signed it
    avatar_exp        INTEGER,
    reached_at        INTEGER,                           -- when their site last answered
    missing_since     INTEGER,                           -- when it stopped answering (NULL: it's answering)
    said_no           INTEGER NOT NULL DEFAULT 0,        -- 1: it says this site isn't connected
    items_since       INTEGER,                           -- their posts are copied here as of this (their clock)
    items_checked_at  INTEGER,                           -- when their site was last asked (this site's clock)
    unmoved_since     INTEGER,
    -- When this site last asked a friend's or group's site again for posts whose photo links had run out or soon would
    -- (friendcopies.js refreshLinks, groupcopies.js refreshGroupLinks), and a friend's site for their profile picture
    -- (renewPictures), so a site that can't be reached isn't asked on every page.
    links_asked_at    INTEGER,
    avatar_asked_at   INTEGER,
    -- Birthdays (birthdays.js, PROTOCOL.md 7.11). The owner's choice is in settings ('birthday': day, month, whether
    -- friends may know, whether to put up a birthday post, where they are) and their signed say-so beside it
    -- ('birthday_signed'). A friend's, as their signed say-so told this site: here, for this friend alone.
    birthday          TEXT
);
CREATE INDEX connections_identity ON connections(identity);

-- On a new site, a move here from another (move.js): the request this site's passkey signed, then the old site's
-- identity once its owner has agreed there. Gone once the posts have moved and the identity is this site's own.
CREATE TABLE move_in (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    from_origin  TEXT NOT NULL,                          -- the old site
    -- base64url: {v: 2, kind: "move", from, to, hosting, passkey, at}
    request      TEXT NOT NULL,
    proof        TEXT NOT NULL,                          -- JSON: this site's passkey's signature of it
    -- the identity moving here, once the old site has signed the move
    person       TEXT,
    chain        TEXT,                                   -- JSON [{bytes, sig}]: that identity, the move included
    created_at   INTEGER NOT NULL
);

CREATE TABLE copies (
    id             TEXT PRIMARY KEY,                     -- the post's id (its list's)
    connection_id  INTEGER,                              -- the friend whose site holds it, or…
    group_id       INTEGER,                              -- …the group (groups.id) whose site holds it
    author         TEXT NOT NULL,                        -- who wrote it (a person id)
    -- JSON: its first record, as sent ({record, sig, content, salt})
    record         TEXT NOT NULL,
    -- JSON: what it says now ({text, photos: [{item, hash, ..., src, thumbSrc}]})
    content        TEXT NOT NULL,
    earlier        TEXT,                                 -- JSON [{text, replaced_at}]: what its words said before
    edited_at      INTEGER,
    comments       INTEGER NOT NULL DEFAULT 0,           -- whether it shows "Comments" or "Comment"
    created_at     INTEGER NOT NULL,                     -- when its host took it
    changed_at     INTEGER NOT NULL,                     -- when its host last changed it (the host's clock)
    checked_n      INTEGER,                              -- the newest point in its list this site has checked
    checked_head   TEXT,
    -- A friend's poll or event as their site last said: its votes or answers (the host's totals, checked when it's
    -- opened).
    tally          TEXT,
    -- Where its list was up to when its site last sent it: a real point in it, which a vote or answer signed from Home
    -- says it saw (lists.js `seen`).
    list_n         INTEGER,
    list_head      TEXT,
    -- Older posts (friendcopies.js olderItems): a friend's posts older than those kept here are read from their site
    -- when the owner asks for them, checked like any other, and kept for a day (so opening one works) before the usual
    -- trimming (trimFriend) may take them again.
    kept_until     INTEGER
);
CREATE INDEX copies_created ON copies(created_at);
CREATE INDEX copies_group ON copies(group_id, created_at) WHERE group_id IS NOT NULL;
CREATE INDEX copies_connection ON copies(connection_id, created_at) WHERE connection_id IS NOT NULL;

CREATE TABLE notices (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    -- 'post', 'comment', 'mention', 'here' (a group's @here), 'invite', 'changed', 'cancelled'
    kind           TEXT NOT NULL,
    fp             TEXT NOT NULL,                        -- the record it's about
    -- the friend: whose site it's on, or (own) who wrote it on the owner's post; or…
    connection_id  INTEGER,
    group_id       INTEGER,                              -- …the group whose site it's on
    own            INTEGER NOT NULL DEFAULT 0,           -- 1: on the owner's own post or photo
    -- the item it's on (a post, or a photo in one): what an open page asks about
    item           TEXT NOT NULL,
    -- where to look: the post (its id), or <post id>/photos/<n> for one of its photos
    target         TEXT NOT NULL,
    -- who wrote it, as their signed profile (or the friend's name here) says
    actor          TEXT,
    text           TEXT,                                 -- the start of it
    created_at     INTEGER NOT NULL,
    -- Notices about what the owner sent (sentchecks.js): 'removed' and 'missing' (Notifications), and 'forged' (Home,
    -- until cleared: something signed as them that their site never sent). `about`: what of theirs ('comment', 'post',
    -- 'vote'…).
    about          TEXT,
    dismissed_at   INTEGER,
    -- notices.author: whose record set it off (their identity), so one writer's mentions and replies are capped across
    -- every friend's site and group (notes.js keepNotice), not only by the site they came through.
    author         TEXT,
    UNIQUE (kind, fp)
);
CREATE INDEX notices_by_time ON notices(created_at);
CREATE INDEX notices_by_author ON notices(author, created_at) WHERE author IS NOT NULL;
CREATE INDEX notices_by_connection ON notices(connection_id, created_at) WHERE connection_id IS NOT NULL;
CREATE INDEX notices_by_group ON notices(group_id, created_at) WHERE group_id IS NOT NULL;

-- Mention receipts (receipts.js) about a comment in a group, as well as on a friend's post: which group's site took it.
CREATE TABLE mention_receipts (
    fp             TEXT PRIMARY KEY,                     -- the comment (its record's fingerprint)
    connection_id  INTEGER,                              -- the friend whose post it's on (the host), or…
    group_id       INTEGER,                              -- …the group whose site holds it
    item           TEXT NOT NULL,                        -- the post, or a photo in one
    n              INTEGER NOT NULL,                     -- where the host's receipt says it took it…
    head           TEXT NOT NULL,                        -- …and the running fingerprint there
    writer         TEXT NOT NULL,                        -- who wrote it (a person id)
    -- 'unchecked', 'ok', or 'hidden' (the host shows something else at that point)
    state          TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    checked_at     INTEGER
);
CREATE INDEX mention_receipts_unchecked ON mention_receipts(connection_id, state);
CREATE INDEX mention_receipts_group ON mention_receipts(group_id, state) WHERE group_id IS NOT NULL;

CREATE TABLE groups (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    name                TEXT NOT NULL,
    about               TEXT,
    created_at          INTEGER NOT NULL,
    -- a member's site: the group's site (NULL on the group's own site: the group)
    origin              TEXT,
    remote_id           INTEGER,
    host_name           TEXT,                            -- its owner's name
    -- the setup code of a group's site made here, until it's claimed
    setup               TEXT,
    joined_at           INTEGER,
    role                TEXT,
    -- a group's Worker this site made (and its account and database)
    script              TEXT,
    account             TEXT,
    database            TEXT,
    -- In a group's Worker: whether any member may use @here (1), or only its owner and admins (0, the default).
    here_anyone         INTEGER NOT NULL DEFAULT 0,
    -- A group's identity, owned by the person who made it (identitychain.js, groupidentity.js). On a member's site, each
    -- group is tied to it once it has one; a group the owner here started and never finished setting up has none.
    identity            TEXT,
    -- A group's posts are copied here as of this (the group's clock), and when its site was last asked (this site's
    -- clock).
    items_since         INTEGER,
    items_checked_at    INTEGER,
    closed_at           INTEGER,                         -- when its owner closed it: it goes 30 days after
    closed_by           TEXT,                            -- the members list's `close` (its fingerprint)
    -- The group's rules, if its owner or an admin has written some: shown on the invite and before joining, and on the
    -- group's pages. (On a member's site, `groups` rows are its memberships; the column is there too, unused.)
    rules               TEXT,
    links_asked_at      INTEGER,
    -- Groups the owner would rather not see on Home (views/home.js): their posts stay on the group's own page.
    off_home            INTEGER NOT NULL DEFAULT 0,
    -- Labels (public/static/labels.js): on a group's site, the labels its admins have set for posts there (JSON list);
    -- on a member's site, as the group last said (membership.js parseGroup). Posts carry their own labels, signed.
    labels              TEXT,
    -- Pinned posts in groups (PROTOCOL.md 10.8 `pin`): on a group's site, the posts its admins have pinned to the top
    -- of its page, newest pin first (JSON list of item ids, at most groups.js MAX_PINNED); on a member's site, as the
    -- group last said (membership.js parseGroup). Which posts are pinned is the group's word; the posts are signed by
    -- their writers.
    pinned              TEXT,
    -- On a member's site, the group's albums as it last said (membership.js parseGroup): [{id, title, by}], for naming
    -- them on its posts and pages.
    albums              TEXT,
    -- When this site last read a group's members list again because the group said something only that list shows
    -- (membership.js membersAgain): at most once a day.
    members_checked_at  INTEGER
);
CREATE UNIQUE INDEX groups_remote ON groups(origin, remote_id);

CREATE TABLE group_members (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id     INTEGER NOT NULL,
    origin       TEXT NOT NULL,
    name         TEXT NOT NULL,
    role         TEXT NOT NULL DEFAULT 'member',
    created_at   INTEGER NOT NULL,
    approved_at  INTEGER,
    -- A group's members list is signed (memberrules.js). On a group's site, each member is recognised by their identity
    -- and their signed `join`; group_members is worked out from the list (groupmembers.js).
    identity     TEXT,
    join_fp      TEXT,
    UNIQUE (group_id, origin)
);
CREATE INDEX group_members_join ON group_members(join_fp);
CREATE INDEX group_members_origin ON group_members(origin);
CREATE INDEX group_members_identity ON group_members(identity);

-- A host's index of the records it took, by fingerprint: so a writer's site can ask what became of its records (one row
-- each), and is told, with each pull, of records signed as its owner that it may not have sent (T6). Not the owner's
-- own records on their own site. `author` goes (NULL) once the record is deleted or removed: nothing kept says whose
-- it was (decision 7); its list and number stay, so its writer can still be told it was deleted or removed.
CREATE TABLE authored (
    fp      TEXT PRIMARY KEY,
    author  TEXT,
    list    TEXT NOT NULL,
    n       INTEGER NOT NULL,
    taken   INTEGER NOT NULL
);
CREATE INDEX authored_by ON authored(author, taken) WHERE author IS NOT NULL;
CREATE INDEX authored_list ON authored(list);

-- People the owner has blocked, by key (decision 20): quietly, so they aren't told.
CREATE TABLE blocks (
    person      TEXT PRIMARY KEY,
    name        TEXT NOT NULL,                           -- as they were known when blocked
    created_at  INTEGER NOT NULL
);

-- Daily limits. allowances: callers past a quarter of their daily allowance on this site (allowances.js), saved now and then so the
--   object sleeping doesn't start them afresh; everyone else is counted in memory only. One row a caller: today's.
CREATE TABLE allowances (
    person   TEXT PRIMARY KEY,
    day      INTEGER NOT NULL,                           -- UTC day number (seconds / 86400)
    calls    INTEGER NOT NULL,
    rows     INTEGER NOT NULL,
    -- What each calling site has had this site write today (security review 2026-12 3m-3: allowances.js), beside the
    -- calls it made and the rows read for it.
    written  INTEGER NOT NULL DEFAULT 0
);

-- usage: requests and rows a day, for the busy-account warning (Cloudflare only). `site` '' is this site's own object;
--   'group:<id>' a group the owner started, as its site last reported it. The last 8 days are kept.
CREATE TABLE usage (
    day           INTEGER NOT NULL,
    site          TEXT NOT NULL,
    requests      INTEGER NOT NULL DEFAULT 0,
    rows_read     INTEGER NOT NULL DEFAULT 0,
    rows_written  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, site)
);

CREATE TABLE thread_cache (
    -- the conversation's list: a friend's or group's post (copies.id)
    list     TEXT NOT NULL,
    page     INTEGER NOT NULL,                           -- entries in pages of 50, from the first kept
    entries  TEXT NOT NULL,                              -- JSON: each entry as checked (threads.js)
    PRIMARY KEY (list, page)
);

-- How many identities new to this site each other site (a group's, a friend's) has had it learn today, so one can't
-- make it learn more than a few thousand a day (identities.js learnPeopleIn). Yesterday's and older rows are dropped.
CREATE TABLE learning (
    host     TEXT NOT NULL,                              -- the site that sent them (its address)
    day      INTEGER NOT NULL,                           -- days since 1970 (UTC)
    n        INTEGER NOT NULL,
    PRIMARY KEY (host, day)
);

-- Mute (docs/safety-plan.md 3.2): someone whose posts the owner would rather not see, without unfriending or blocking
-- them. By key, as a block is (blocks.js), so it works for group members who aren't friends and holds if they move site.
-- Local only: nobody is told, and nothing is sent.
CREATE TABLE mutes (
    person      TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);

-- Telling whoever runs a space about something in it (docs/safety-plan.md 3.3; src/groupsite/reports.js).
--
-- On the site holding what's reported (a person's, for a comment on one of their posts; a group's, for a post or comment
-- in it): one row a report. `about` is the record's fingerprint, `item` the list it's on, `author` who wrote it, `copy`
-- what it said ({kind, text, photos}: on the first report about it; later ones hold null), kept until 90 days after
-- it's dealt with even if its writer deletes it, so deleting doesn't make the problem go away. `reporter` is null when
-- they chose not to be named: then nothing here says who. `outcome`: 'removed', 'left' or 'member' (its writer removed
-- from the group), with who dealt with it and any word back.
CREATE TABLE reports (
    id             TEXT PRIMARY KEY,
    item           TEXT NOT NULL,
    about          TEXT NOT NULL,
    author         TEXT NOT NULL,
    reason         TEXT NOT NULL,
    note           TEXT,
    reporter       TEXT,
    reporter_name  TEXT,
    copy           TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    handled_at     INTEGER,
    handled_by     TEXT,
    outcome        TEXT,
    word           TEXT
);
CREATE INDEX reports_about ON reports (about);
CREATE INDEX reports_open ON reports (handled_at, created_at);

-- The day's caps on reports (10 a person, once a thing), kept across restarts without naming anyone: each key is a
-- SHA-256 of the day's random salt (settings 'report_salt', made afresh each day) with the person, or the person and
-- the thing. Yesterday's rows and salt go when today's first report comes.
CREATE TABLE report_caps (
    key  TEXT PRIMARY KEY,
    n    INTEGER NOT NULL,
    day  INTEGER NOT NULL
);

-- On the reporter's own site: what its owner reported, and where (a friend, or a group), so it can ask what became of
-- each (hourly, as sent records are: sentchecks.js) and say so quietly in Notifications.
CREATE TABLE reports_sent (
    id             TEXT PRIMARY KEY,
    connection_id  INTEGER,
    group_id       INTEGER,
    item           TEXT NOT NULL,
    post           TEXT NOT NULL,
    reason         TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    outcome        TEXT,
    word           TEXT,
    done_at        INTEGER,
    late_told      INTEGER NOT NULL DEFAULT 0,
    checked_at     INTEGER NOT NULL DEFAULT 0
);

-- Groups (docs/safety-plan.md 3.4).
-- On a group's site: members an admin removed, by key, so they can't ask to join again with an invite link until an
-- admin lets them (leaving doesn't put anyone here; nor does turning down a request). Their name, as the members list
-- had it, for the admins' page.
-- `clearing`: an admin asked to clear up what they wrote, and there's more to go (done a few hundred at a time).
CREATE TABLE group_removed (
    person      TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    removed_at  INTEGER NOT NULL,
    clearing    INTEGER NOT NULL DEFAULT 0
);

-- On the friend's site: requests it passed on, by the friend who asked (`origin`), for its limits (a few a day each).
CREATE TABLE passed_on (
    at      INTEGER NOT NULL,
    origin  TEXT NOT NULL
);
CREATE INDEX passed_on_at ON passed_on(at);

-- On a group's site: a member's posts whose photos couldn't be copied from their site, by day (groupposts.js newPost).
-- The post is taken back, and its writes with it, so without counting these a member could repeat it all day past every
-- posting limit (security review 2026-11 M8). A few a day are allowed, for real network trouble.
CREATE TABLE photo_tries (
    identity  TEXT NOT NULL,
    day       INTEGER NOT NULL,
    n         INTEGER NOT NULL,
    PRIMARY KEY (identity, day)
);

-- Introductions a friend's site sent (POST /_p/introduce), kept or not, by day: the daily limit counts every one, so the
-- answer never depends on whom the owner here already knows, has declined or has blocked (security review 2026-11 M3).
CREATE TABLE introduce_log (
    at             INTEGER NOT NULL,
    connection_id  INTEGER NOT NULL
);
CREATE INDEX introduce_log_at ON introduce_log(at);

-- Who a post is for (docs: PROTOCOL.md 7.7). A post may now be for chosen friends, as an event is: its record carries the
-- salted fingerprint of who, and item_guests says who (items.audience 'invited'). "Me only" is a guest list of nobody.
-- Friend lists are the owner's own names for groups of friends, never shown to anyone else. A list is copied onto a post
-- as it's posted: changing the list later doesn't change who sees posts already made, except that someone taken off a
-- list can also be taken off its earlier posts (audiences.js).
CREATE TABLE friend_lists (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);

CREATE TABLE friend_list_members (
    list_id        INTEGER NOT NULL,
    connection_id  INTEGER NOT NULL,
    PRIMARY KEY (list_id, connection_id)
);
CREATE INDEX friend_list_members_connection ON friend_list_members(connection_id);

-- What went wrong lately (errors.js): the site's last few errors, kept a week, for the owner to copy from Help and send
-- to whoever's helping. Where (the page, with ids blanked) and what (the error, with addresses blanked); nothing else.
CREATE TABLE errors (
    id       INTEGER PRIMARY KEY,
    at       INTEGER NOT NULL,
    place    TEXT NOT NULL,
    message  TEXT NOT NULL,
    version  TEXT NOT NULL
);

-- Likes (likes.js, PROTOCOL.md 7.10): on posts and photos kept here (the owner's, on a person's site; members', on a
-- group's), as their likers signed them, never on the item's list. One per person per item: the newest they signed,
-- `liked` 0 once taken back (kept, so an older like sent again can't bring it back). Shown only to whoever wrote the item.
CREATE TABLE likes (
    item     TEXT NOT NULL,
    person   TEXT NOT NULL,
    liked    INTEGER NOT NULL,
    at       INTEGER NOT NULL,                           -- when they signed it, as the record says
    sent     TEXT NOT NULL,                              -- the signed record, as sent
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

-- What the owner here has liked on friends' and groups' sites, to show the heart filled in. Theirs alone.
CREATE TABLE liked (
    item  TEXT PRIMARY KEY,
    at    INTEGER NOT NULL
);

-- The diary (diary.js, public/static/diary.js, PROTOCOL.md 7.12): posts for the owner alone, locked in their browser
-- before they're signed. Its key is never here: only copies of it, each locked with something the site never has: one
-- with the owner's recovery code, and one for each passkey that can give a secret of its own (WebAuthn PRF).
CREATE TABLE diary_keys (
    kind        TEXT NOT NULL,                           -- 'recovery' or 'passkey'
    credential  TEXT NOT NULL DEFAULT '',                -- the passkey's id ('' for the recovery copy)
    wrapped     TEXT NOT NULL,                           -- base64url: 12 bytes of IV, then the key locked with AES-GCM
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (kind, credential)
);

-- Shared albums in groups (PROTOCOL.md 10.16). On a group's site, its albums: any member may start one, and whoever
-- did, or an admin, may rename or delete it. An album is the group's word, like its name; what puts photos in one is a
-- signed post naming it (content `album`), so the posts in an album are found by that.
CREATE TABLE group_albums (
    id          TEXT PRIMARY KEY,                        -- random, made by the group
    title       TEXT NOT NULL,
    author      TEXT NOT NULL,                           -- who started it (a person id)
    created_at  INTEGER NOT NULL
);

-- What the owner deleted from their Facebook download (photos.js deleteFacebookPost, deletePhoto): a post by its key,
-- a photo or video by its file's SHA-256. Importing the download again leaves them out (importer.js finish).
CREATE TABLE facebook_removed (
    what        TEXT NOT NULL,                           -- 'post' | 'media'
    key         TEXT NOT NULL,
    removed_at  INTEGER NOT NULL,
    PRIMARY KEY (what, key)
);

CREATE TABLE copy_allowance (
    source   TEXT NOT NULL,
    day      INTEGER NOT NULL,
    n        INTEGER NOT NULL,
    PRIMARY KEY (source, day)
);

CREATE TABLE members_changed (
    id  INTEGER PRIMARY KEY CHECK (id = 1),
    n   INTEGER NOT NULL
);

-- How many times today this site has fetched someone's identity again because a call didn't check with the key it
-- knew (identities.js mayRefetch): one row, at most a few hundred a day for the whole site (security review 2026-12
-- 3m-3).
CREATE TABLE refetches (
    id   INTEGER PRIMARY KEY CHECK (id = 1),
    day  INTEGER NOT NULL,
    n    INTEGER NOT NULL
);

CREATE TABLE identity_hosts (
    person   TEXT NOT NULL,
    host     TEXT NOT NULL,
    PRIMARY KEY (person, host)
) WITHOUT ROWID;
CREATE INDEX identity_hosts_host ON identity_hosts(host);

CREATE TABLE learnt_by (
    host  TEXT PRIMARY KEY,
    n     INTEGER NOT NULL
);

-- What friends are shown of the Facebook download, read without going through all of it each time (share.js; security
-- review 2026-12 G1): how many posts, and how many photos and videos in no album, kept here (counted again whenever
-- they change), and the photos of a set in the order they're shown.
CREATE TABLE share_counts (
    key  TEXT PRIMARY KEY,
    n    INTEGER NOT NULL
);

CREATE TRIGGER identities_profile_changed AFTER UPDATE OF profile ON identities WHEN NEW.profile IS NOT OLD.profile BEGIN
    UPDATE identities SET updated_at = CAST(strftime('%s', 'now') AS INTEGER) WHERE person = NEW.person;
END;
CREATE TRIGGER thread_cache_copy_gone AFTER DELETE ON copies BEGIN
    DELETE FROM thread_cache WHERE list = OLD.id;
END;
CREATE TRIGGER thread_cache_group_gone AFTER DELETE ON groups WHEN OLD.identity IS NOT NULL BEGIN
    DELETE FROM thread_cache WHERE list = OLD.identity;
END;
CREATE TRIGGER members_changed_in AFTER INSERT ON group_members BEGIN UPDATE members_changed SET n = n + 1 WHERE id = 1; END;
CREATE TRIGGER members_changed_row AFTER UPDATE OF origin, name, identity, approved_at ON group_members BEGIN UPDATE members_changed SET n = n + 1 WHERE id = 1; END;
CREATE TRIGGER members_changed_out AFTER DELETE ON group_members BEGIN UPDATE members_changed SET n = n + 1 WHERE id = 1; END;

INSERT INTO members_changed (id, n) VALUES (1, 0);
INSERT INTO share_counts (key, n) VALUES ('posts', 0);
INSERT INTO share_counts (key, n) VALUES ('other', 0);
INSERT INTO share_counts (key, n) VALUES ('videos', 0);
