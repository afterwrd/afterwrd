-- Pinned posts in groups (PROTOCOL.md 10.8 `pin`): on a group's site, the posts its admins have pinned to the top of
-- its page, newest pin first (JSON list of item ids, at most groups.js MAX_PINNED); on a member's site, as the group
-- last said (membership.js parseGroup). Which posts are pinned is the group's word; the posts are signed by their writers.
ALTER TABLE groups ADD COLUMN pinned TEXT;
