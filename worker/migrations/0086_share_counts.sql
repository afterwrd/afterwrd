-- What friends are shown of the Facebook download, read without going through all of it each time (share.js; security
-- review 2026-12 G1): how many posts, and how many photos and videos in no album, kept here (counted again whenever
-- they change), and the photos of a set in the order they're shown.
CREATE TABLE IF NOT EXISTS share_counts (key TEXT PRIMARY KEY, n INTEGER NOT NULL);
INSERT OR REPLACE INTO share_counts (key, n) SELECT 'posts', COUNT(*) FROM posts WHERE source = 'facebook';
INSERT OR REPLACE INTO share_counts (key, n) SELECT 'other', COUNT(*) FROM media WHERE album_id IS NULL AND source = 'facebook' AND hash IS NOT NULL AND kind = 'photo';
INSERT OR REPLACE INTO share_counts (key, n) SELECT 'videos', COUNT(*) FROM media WHERE album_id IS NULL AND source = 'facebook' AND hash IS NOT NULL AND kind = 'video';
CREATE INDEX IF NOT EXISTS media_loose ON media(kind, COALESCE(created_at, 0), id) WHERE album_id IS NULL AND source = 'facebook' AND hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS media_album_order ON media(album_id, COALESCE(created_at, 0), id) WHERE hash IS NOT NULL;
