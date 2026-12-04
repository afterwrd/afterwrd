-- What a friend's or group's site can make this one keep (security review 2026-12 D3, E2). A group's posts now count
-- against a daily allowance of copies as a friend's do, so the allowance is kept by where the copies came from: 'c<id>'
-- for a friend (connections.id), 'g<id>' for a group (groups.id). A day's counts start again; nothing else is lost.
DROP TABLE copy_allowance;
CREATE TABLE copy_allowance (
    source  TEXT NOT NULL,
    day     INTEGER NOT NULL,
    n       INTEGER NOT NULL,
    PRIMARY KEY (source, day)
);

-- Trimming a friend's copies (friendcopies.js trimCopies) reads them newest first, as a group's already are.
CREATE INDEX copies_connection ON copies(connection_id, created_at) WHERE connection_id IS NOT NULL;
