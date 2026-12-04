-- How many times today this site has fetched someone's identity again because a call didn't check with the key it
-- knew (identities.js mayRefetch): one row, at most a few hundred a day for the whole site (security review 2026-12
-- 3m-3).
CREATE TABLE IF NOT EXISTS refetches (id INTEGER PRIMARY KEY CHECK (id = 1), day INTEGER NOT NULL, n INTEGER NOT NULL);
