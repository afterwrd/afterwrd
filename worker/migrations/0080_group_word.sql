-- A group's own word that it had closed, unsigned, was kept for good as if the owner had signed it (security review
-- 2026-12 E3): only the owner's signed close (closed_by) closes a group here now. Any closure kept on the group's word
-- alone is forgotten, and the group read again from the start, so the copies it took away come back.
UPDATE groups SET items_since = 0, items_checked_at = 0 WHERE closed_at IS NOT NULL AND closed_by IS NULL;
UPDATE groups SET closed_at = NULL WHERE closed_by IS NULL;
-- When this site last read a group's members list again because the group said something only that list shows
-- (membership.js membersAgain): at most once a day.
ALTER TABLE groups ADD COLUMN members_checked_at INTEGER;
-- How busy a group's site said it had been, kept for a group whose Worker isn't in this account (security review
-- 2026-12 E5): only a group this site made counts towards Home's busy-account warning.
DELETE FROM usage WHERE site LIKE 'group:%' AND site NOT IN (SELECT 'group:' || id FROM groups WHERE script IS NOT NULL AND script != '');
