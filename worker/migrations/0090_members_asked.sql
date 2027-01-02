-- When a group's members were last asked for, apart from when they were last told (checked_at): a group that doesn't answer
-- no longer makes an old list count as a fresh one.
ALTER TABLE group_member_cache ADD COLUMN asked_at INTEGER;
