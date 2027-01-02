-- Stored files that may have nothing using them any more, noted before they're deleted and until they have been, so one that
-- couldn't be deleted at the time is looked at again the next time anything is (photofiles.js removeUnusedFiles).
CREATE TABLE unused_files (
    hash   TEXT PRIMARY KEY,
    mark   TEXT NOT NULL,              -- new each time the file's noted, so what was found out before counts for nothing
    wanted INTEGER NOT NULL DEFAULT 0  -- left alone until then: it's going into something new (checkPhotos)
);
