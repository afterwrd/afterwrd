-- Shared albums in groups (PROTOCOL.md 10.16). On a group's site, its albums: any member may start one, and whoever
-- did, or an admin, may rename or delete it. An album is the group's word, like its name; what puts photos in one is a
-- signed post naming it (content `album`), so the posts in an album are found by that.
CREATE TABLE group_albums (
    id          TEXT PRIMARY KEY,      -- random, made by the group
    title       TEXT NOT NULL,
    author      TEXT NOT NULL,         -- who started it (a person id)
    created_at  INTEGER NOT NULL
);
CREATE INDEX items_album ON items (json_extract(content, '$.album')) WHERE json_extract(content, '$.album') IS NOT NULL;
-- On a member's site, the group's albums as it last said (membership.js parseGroup): [{id, title, by}], for naming
-- them on its posts and pages.
ALTER TABLE groups ADD COLUMN albums TEXT;
