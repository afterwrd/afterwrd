-- Who a post is for (docs: PROTOCOL.md 7.7). A post may now be for chosen friends, as an event is: its record carries the
-- salted fingerprint of who, and item_guests says who (items.audience 'invited'). "Me only" is a guest list of nobody.
-- Friend lists are the owner's own names for groups of friends, never shown to anyone else. A list is copied onto a post
-- as it's posted: changing the list later doesn't change who sees posts already made, except that someone taken off a
-- list can also be taken off its earlier posts (friendlists.js).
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

-- On the owner's own posts, for them alone: "Only you", or the list's name as it was when posted (null: friends picked
-- one by one, or everyone), and which list it came from (null once that list is deleted).
ALTER TABLE items ADD COLUMN audience_label TEXT;
ALTER TABLE items ADD COLUMN audience_list INTEGER;
