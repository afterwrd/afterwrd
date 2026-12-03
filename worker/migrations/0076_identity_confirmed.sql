-- Other people's identity changes wait for their own site to confirm them (security review 2026-11 M1; identities.js
-- confirmFrom): when it said a slow change had taken effect there. 0 for a document this site saw before it asked,
-- which settles by its 7 days, as it did then. NULL: not confirmed.
ALTER TABLE identity_seen ADD COLUMN confirmed_at INTEGER;
UPDATE identity_seen SET confirmed_at = 0;
-- When this site last asked someone's site about a change of theirs that's waiting here (confirmLater): hourly at most.
ALTER TABLE identities ADD COLUMN confirm_asked_at INTEGER
