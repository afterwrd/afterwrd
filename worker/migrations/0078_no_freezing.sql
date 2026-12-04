-- An identity is no longer frozen when two versions of it are seen: the one its own site serves is kept, and one from
-- anywhere else is dropped (identities.js learnIdentity; security review 2026-12 A4). A passkey removed long ago could
-- sign another version of an old document and freeze its owner for good at any site that read it, so every freeze
-- there is now is lifted: the next fetch from the identity's own site puts its chain right.
ALTER TABLE identities DROP COLUMN frozen_at;
