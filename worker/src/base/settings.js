// The `settings` table: one row per setting, a key and a text value. Every key the site uses is named here, and a plain
// read, write or removal goes through these helpers, so nothing else spells out the table. What stays written where it is
// used, because it is more than a read or a write: a write that claims (only one of two requests at once gets it), a
// JSON merge (auto.js, friendchecks.js), or a compare-and-set.
//
// The statement helpers return a prepared statement, to run alone (`.run()`) or inside a `db.batch([...])`; a read gives
// the text, or null when there's no such row. A value that is JSON is parsed by whoever reads it.

/** Every key in the `settings` table, by what it holds. */
export const SETTING = {
  // The site's own keys and secrets (hostingkey.js, auth.js, share.js, push.js, reports.js)
  hostingKey: "hosting_key", hostingKeyNext: "hosting_key_next", challengeKey: "challenge_key", mediaKey: "media_key",
  pushVapid: "push_vapid", reportSalt: "report_salt",
  // What the owner chose
  sections: "sections", friendsSee: "friends_see", profileHash: "profile_hash", coverHash: "cover_hash",
  birthday: "birthday", birthdaySigned: "birthday_signed", birthdayPosted: "birthday_posted", diaryCheck: "diary_check",
  // Updating, signing and recovering
  autoUpdate: "auto_update", autoLock: "auto_lock", latestRelease: "latest_release", updateProblem: "update_problem",
  recovering: "recovering", recovered: "recovered", peopleForgottenAt: "people_forgotten_at",
  // Friends' checks, and what Home has put away
  checkGrant: "check_grant", checkAttempts: "check_attempts", friendVersions: "friend_versions",
  fingerprints: "fingerprints", // fingerprints.js: releases' fingerprints this site has seen Cloudflare give in its own account
  fingerprintWorker: "fingerprint_worker", // the placeholder Worker being used for that (fingerprints.js workOut)
  checkUploadAway: "check_upload_away", checkFailureAway: "check_failure_away",
  friendsStatusAway: "friends_status_away", sentRoundAt: "sent_round_at", devicesSeen: "devices_seen", devicesSeenRow: "devices_seen_row",
  // A group's own site
  groupClosed: "group_closed",
};

/** The statement that reads a setting (a row with `value`, or none). @param {D1Database} db @param {string} key */
export const getSettingStatement = (db, key) => db.prepare("SELECT value FROM settings WHERE key = ?").bind(key);

/** A setting's text, or null. @param {D1Database} db @param {string} key @returns {Promise<string | null>} */
export async function getSetting(db, key) {
  const row = await getSettingStatement(db, key).first();
  return row ? String(row.value) : null;
}

/** Whether there's a setting at all. @param {D1Database} db @param {string} key */
export async function hasSetting(db, key) {
  return Boolean(await db.prepare("SELECT 1 FROM settings WHERE key = ?").bind(key).first());
}

/** Set it, replacing what was there. @param {D1Database} db @param {string} key @param {string} value */
export const setSetting = (db, key, value) => db.prepare(
  "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2").bind(key, value);

/** Set it only if there's none yet (the first one wins). @param {D1Database} db @param {string} key @param {string} value */
export const setSettingIfNone = (db, key, value) => db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind(key, value);

/** Remove it. @param {D1Database} db @param {string} key */
export const removeSetting = (db, key) => db.prepare("DELETE FROM settings WHERE key = ?").bind(key);

/** A setting kept as a JSON object: its fields, or {} if there's none (or it can't be read). @param {D1Database} db @param {string} key @returns {Promise<any>} */
export async function jsonSetting(db, key) {
  const raw = await getSetting(db, key).catch(() => null);
  return raw ? JSON.parse(raw) : {};
}

/**
 * Changes some fields of a setting kept as a JSON object, in one statement (a JSON merge patch: a field set to null is
 * removed), so two changes at once don't undo each other. @param {D1Database} db @param {string} key @param {object} change
 */
export const patchSetting = (db, key, change) => db.prepare(`INSERT INTO settings (key, value) VALUES (?1, json_patch('{}', ?2))
  ON CONFLICT(key) DO UPDATE SET value = json_patch(settings.value, ?2)`).bind(key, JSON.stringify(change));
