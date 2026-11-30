-- Older posts (friendcopies.js olderItems): a friend's posts older than those kept here are read from their site when
-- the owner asks for them, checked like any other, and kept for a day (so opening one works) before the usual trimming
-- (trimFriend) may take them again.
ALTER TABLE copies ADD COLUMN kept_until INTEGER;

-- Groups the owner would rather not see on Home (views/home.js): their posts stay on the group's own page.
ALTER TABLE groups ADD COLUMN off_home INTEGER NOT NULL DEFAULT 0;
