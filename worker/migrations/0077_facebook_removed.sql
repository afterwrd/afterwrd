-- What the owner deleted from their Facebook download (photos.js deleteFacebookPost, deletePhoto): a post by its key,
-- a photo or video by its file's SHA-256. Importing the download again leaves them out (importer.js finish).
CREATE TABLE facebook_removed (
    what        TEXT NOT NULL,           -- 'post' | 'media'
    key         TEXT NOT NULL,
    removed_at  INTEGER NOT NULL,
    PRIMARY KEY (what, key)
)
