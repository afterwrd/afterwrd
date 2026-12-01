-- Labels (public/static/labels.js): on a group's site, the labels its admins have set for posts there (JSON list); on a
-- member's site, as the group last said (membership.js parseGroup). Posts carry their own labels, signed.
ALTER TABLE groups ADD COLUMN labels TEXT;
