-- An introduction the owner put away is kept, marked, for its 60 days, so the same one can't be sent again the next
-- day (connect.js receiveIntroduction; security review 2026-12 C2).
ALTER TABLE introductions ADD COLUMN dismissed_at INTEGER;
