-- What each calling site has had this site write today (security review 2026-12 3m-3: allowances.js), beside the
-- calls it made and the rows read for it.
ALTER TABLE allowances ADD COLUMN written INTEGER NOT NULL DEFAULT 0;
