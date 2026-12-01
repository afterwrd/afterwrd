-- The diary (diary.js, public/static/diary.js, PROTOCOL.md 7.12): posts for the owner alone, locked in their browser
-- before they're signed. Its key is never here: only copies of it, each locked with something the site never has: one
-- with the owner's recovery code, and one for each passkey that can give a secret of its own (WebAuthn PRF).
CREATE TABLE diary_keys (
    kind        TEXT NOT NULL,             -- 'recovery' or 'passkey'
    credential  TEXT NOT NULL DEFAULT '',  -- the passkey's id ('' for the recovery copy)
    wrapped     TEXT NOT NULL,             -- base64url: 12 bytes of IV, then the key locked with AES-GCM
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (kind, credential)
);
