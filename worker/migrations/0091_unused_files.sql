-- Stored files nothing uses any more that couldn't be deleted at the time (uploads kept coming): looked at again the next time
-- anything is deleted (photofiles.js removeUnusedFiles).
CREATE TABLE unused_files (
    hash  TEXT PRIMARY KEY
);
