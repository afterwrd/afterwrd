-- Birthdays (birthdays.js, PROTOCOL.md 7.11). The owner's choice is in settings ('birthday': day, month, whether
-- friends may know, whether to put up a birthday post, where they are) and their signed say-so beside it
-- ('birthday_signed'). A friend's, as their signed say-so told this site: here, for this friend alone.
ALTER TABLE connections ADD COLUMN birthday TEXT;
