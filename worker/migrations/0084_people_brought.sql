-- People a friend's or group's site had this one learn (identities.js learnPeopleIn), and who brought them, so they can
-- be forgotten once nothing here needs them (forgetPeople), and how many each friend or group has brought in all, so
-- one that makes people up can't have this site keep thousands more every day (security review 2026-12 3m-2).
ALTER TABLE identities ADD COLUMN brought_at INTEGER;
CREATE TABLE IF NOT EXISTS identity_hosts (person TEXT NOT NULL, host TEXT NOT NULL, PRIMARY KEY (person, host)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS identity_hosts_host ON identity_hosts(host);
CREATE TABLE IF NOT EXISTS learnt_by (host TEXT PRIMARY KEY, n INTEGER NOT NULL);
-- What `learning` counted was by the sending site's address; it's by its identity now. A day's counts start again.
DELETE FROM learning;
