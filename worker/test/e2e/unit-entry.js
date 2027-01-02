// The one way the quick tests load src/ modules that can't be imported straight into node: those that import
// cloudflare:workers, or a .sql file, or anything that does. test/quick.sh bundles this file with esbuild
// (cloudflare:workers stood in for by workers-stub.js, .sql loaded as text) into $OUT/bundle.mjs, which forged.mjs,
// keys.mjs, lists.mjs, sitecheck.mjs, logic.mjs and migrate.mjs here, and test/exports.mjs, import; build it first (run
// quick.sh) to run any of them alone. Modules that need neither are imported from src/ directly (test/webpush.mjs,
// test/sqlite.mjs, and the helpers' own signing). Grouped below by the suite that uses each name.
//
// What forged.mjs tests.
export { parseMedia, signedLink } from "../../src/move/facebookfriends.js";
export { callSite, siteOrigin } from "../../src/signed/sites.js";
export { busyText, busyUntil, isBehind, isDuplicate } from "../../src/signed/calls.js";
export { checkedValue } from "../../src/move/uploads.js";
export { cleanEvent, icsFile, readEventForm } from "../../src/posts/calendar.js";
export { cloudflareReader, cloudflareWriter } from "../../src/update/cloudflareapi.js";
export { findWorker, loadRelease } from "../../src/update/deploy.js";
export { serveStatic } from "../../src/base/static.js";
export { linkify } from "../../src/views/format.js";
export { photoDelete } from "../../src/views/items.js";
export { ownerMain } from "../../src/views/nav.js";
export { TABS } from "../../public/static/onward.js";
export { attempt, background } from "../../src/base/errors.js";
export { handleBlocks } from "../../src/friends/blocks.js";
export { handleMutes } from "../../src/friends/mutes.js";
export { CLIENT_ID } from "../../src/update/cloudflare.js";
export { EARLIER_CLIENTS, grantClient, lastingGrant } from "../../src/update/lastinggrant.js";
export { connectFlow } from "../../src/update/connectflow.js";
export { noteAddress, selfHosted } from "../../src/base/hosting.js";
export { D1_BINDING, databaseToKeep, GROUP_SECRETS, ownSecrets, releaseMetadata, SITE_BINDINGS, SITE_SECRETS, workerKind } from "../../src/update/deploy.js";
// What keys.mjs tests (afterwrd 2).
export * as signed from "../../public/static/signed.js";
export { checkDelegation, checkPasskeyProof, forked, readIdentity, SLOW_SECONDS } from "../../src/signed/identitychain.js";
export { checkCall, signCall, CLOCK_SECONDS } from "../../src/signed/signedcalls.js";
export { checkProfile } from "../../src/signed/profiles.js";
export { parseChain } from "../../src/signed/identities.js";
// What keys.mjs tests of a new hosting key (keys.js; security review 2026-12 A1).
export { handleKeys, identitySummary } from "../../src/owner/keyroutes.js";
export { hostingKey } from "../../src/owner/hostingkey.js";
export { ownIdentity } from "../../src/owner/owner.js";
// What lists.mjs tests (afterwrd 2).
export { makeRecord, parseRecord, recordOf } from "../../public/static/records.js";
export { checkRecord, recordTrouble, makeStamp, stampKeys, stampKept } from "../../src/signed/recordcheck.js";
export { Rules, GroupRules, checkList, signHead, checkHead, headOf, PER_AUTHOR, MAX_ENTRIES } from "../../src/signed/lists.js";
export { takeRecord, readList, listEntries } from "../../src/signed/listhost.js";
export { MemberRules, makeRules } from "../../src/groupsite/memberrules.js";
export { local } from "../../src/base/sqlite.js";
// Names as the owner knows people (step 7b).
export { fold } from "../../src/signed/names.js";
// What lists.mjs tests of learning people and keeping their keys (the review of the fixes: F1, F2).
export { forgetPeople, learnPeopleIn, signersIn } from "../../src/signed/peoplebrought.js";
export { keepSentKeys } from "../../src/groups/groupcopies.js";
// What lists.mjs tests of trimming copies (security review 2026-12 D3, E2).
export { actedOn, trimCopies, trimSource, allowedFrom, countFrom } from "../../src/copies/copies.js";
export { friendSource, groupSource } from "../../src/copies/sources.js";
export { ensureSchema } from "../../src/base/migrate.js";
// What migrate.mjs tests: a database from before 2.11 refused, one with all 87 folded migrations taken on.
export { FOLDED, TooOld } from "../../src/base/migrate.js";
export { health } from "../../src/update/switch.js";
export { Outbox } from "../../src/base/outbox.js";
// What lists.mjs tests of what friends are shown of the Facebook download (security review 2026-12 G1).
export { sharePosts, shareAlbum, sharePhoto, shareAlbums } from "../../src/posts/share.js";
// …and of how much an import may write in a day (H4).
export { writesCheck } from "../../src/move/importer.js";
export { ARCHIVE } from "../../public/static/import/schema.js";
export { objectNamed } from "../../src/base/objects.js";
// What test/exports.mjs checks: the tables Download everything gives.
export { TABLES } from "../../src/move/export.js";
// What sitecheck.mjs tests: a check of a site's code and setup, read from Cloudflare (friends' checks).
export { checkSite, siteFiles, siteIn } from "../../src/update/checks.js";
export { findingCodes, TOLD, verdictOf } from "../../src/update/findings.js";
// What logic.mjs tests: the calendar's repeating dates and time zones, what the error log keeps, and like records.
export { finishedAt, hasDate, occurrences, onDate, parseRule, ruleDates, wallClock, zonedMoment } from "../../src/posts/calendar.js";
export { inviteWords, isCode, newCode, readInvite, tokenOf } from "../../src/friends/invites.js";
export { messageOf, placeOf } from "../../src/base/errors.js";
export { OFF_LIST, audienceOf } from "../../public/static/records.js";
export { encode } from "../../public/static/signed.js";
export { birthdayPostFits } from "../../src/posts/birthdays.js";
// What lists.mjs tests of a group finding a member who calls from somewhere else (security review 2026-12 F2).
export { signedMember } from "../../src/groupsite/groupmembers.js";
export { withWork } from "../../src/base/later.js";
// What lists.mjs tests of the daily write budget a calling site has (security review 2026-12 3m-3).
export { chargedTo } from "../../src/base/allowances.js";
export { LIMITS, EDIT_SECONDS, testLimits } from "../../src/base/limits.js";
export { measure, measured } from "../../src/base/timing.js";
// What forged.mjs tests of ids (one test of an id: util.js).
export { ID_PATTERN, idOrNull, isId, readJson } from "../../src/base/util.js";
export { pollTrouble } from "../../src/posts/polls.js";
export { answered, isSaid, Refusal } from "../../src/base/util.js";
export { ownAnswerInTally } from "../../src/copies/relay.js";
export { gonePage, pageEnd } from "../../src/signed/listhost.js";
export { nextSince } from "../../src/copies/copies.js";
// What scan.mjs tests: the findings of the January 2027 scan.
export { checkedMembers } from "../../src/groups/groupjoin.js";
export { takeReport } from "../../src/groupsite/reports.js";
export { memberItems } from "../../src/groupsite/groupposts.js";
export { receiveReceipt } from "../../src/copies/receipts.js";
export { SERVER_TOOLS } from "../../src/owner/servertools.js";
export { whatsSure } from "../../src/update/friendchecks.js";
export { servingMismatchSaid } from "../../src/update/checks.js";
export { workOut as workOutFingerprint } from "../../src/update/fingerprints.js";
export { clearUp } from "../../src/groupsite/grouphost.js";
export { newestSigned } from "../../central/steps.js";
export { itemFromList, photosIn } from "../../src/posts/itemlist.js";
export { createDeviceLink, devicesSeen, newDevices } from "../../src/owner/devices.js";
export { addDevice } from "../../src/owner/push.js";
export { compareMine, compareThread } from "../../src/friends/sentchecks.js";
export { reasonFor } from "../../src/friends/introductions.js";
export { friendCalling } from "../../src/signed/caller.js";
export { forgetCopy, keepFrom } from "../../src/copies/copies.js";
export { keepNotice } from "../../src/copies/notices.js";
export { applyEventChange } from "../../src/copies/notesin.js";
export { followMove } from "../../src/groupsite/groupmembers.js";
export { groupNoteFor } from "../../src/groupsite/groupnotes.js";
export { autoState, listForward } from "../../src/update/autostate.js";
export { failureAway, lastFailure } from "../../src/update/checkgrant.js";
export { MediaStore } from "../../src/base/media.js";
export { addPhotos, checkPhotos, removeUnusedFiles } from "../../src/posts/photofiles.js";
export { empty as emptyGroup } from "../../src/groupsite/groupstate.js";
export { identityStatements } from "../../src/move/movein.js";
export { prepareNotes } from "../../src/base/outbox.js";
export { handleDiaryKeys } from "../../src/posts/diary.js";
export { actionIn } from "../../public/static/import/ingest.js";
export { withoutPlace } from "../../public/static/import/place.js";
export { unzipped, unzippedStart } from "../../public/static/import/unzip.js";
