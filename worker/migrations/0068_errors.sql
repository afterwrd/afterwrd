-- What went wrong lately (errors.js): the site's last few errors, kept a week, for the owner to copy from Help and send
-- to whoever's helping. Where (the page, with ids blanked) and what (the error, with addresses blanked); nothing else.
CREATE TABLE errors (
    id       INTEGER PRIMARY KEY,
    at       INTEGER NOT NULL,
    place    TEXT NOT NULL,
    message  TEXT NOT NULL,
    version  TEXT NOT NULL
);
