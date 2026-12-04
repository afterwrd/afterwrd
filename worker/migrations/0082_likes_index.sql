-- A group's pull for one member (groupposts.js, ?since=): that member's own posts whose likes changed since, found by
-- index rather than by reading every post the group has (security review 2026-12 F1).
CREATE INDEX IF NOT EXISTS items_likes ON items(author, likes_changed_at) WHERE likes_changed_at IS NOT NULL;
