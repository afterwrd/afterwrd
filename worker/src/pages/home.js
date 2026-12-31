// Home, Notifications and Help (routes.js).
import { birthdayPostDue } from "../posts/birthdays.js";
import { audienceChoices } from "../friends/audiences.js";
import { attempt, background, recentErrors } from "../base/errors.js";
import { friendItems } from "../friends/friendcopies.js";
import { pullFriends, pullNew, refreshLinks, renewPictures } from "../friends/friendpull.js";
import { checkSentReports, openCount } from "../groupsite/reports.js";
import { ownItems, ownLabels } from "./items.js";
import { latestComments } from "./notifications.js";
import * as groupcopies from "../groups/groupcopies.js";
import { newDevices } from "../owner/devices.js";
import { identitySummary } from "../owner/keyroutes.js";
import { recoveredHere } from "../owner/recover.js";
import { newPushDevices, pushKey } from "../owner/push.js";
import { securityFixWaiting } from "../update/latest.js";
import { autoState } from "../update/autostate.js";
import { checkAttempts, checkGrant, lastFailure } from "../update/checkgrant.js";
import { friendCheckAlerts } from "../update/friendchecks.js";
import { selfHosted } from "../base/hosting.js";
import { DAY, now } from "../base/util.js";
import { checkSentRound, sentTrouble } from "../friends/sentchecks.js";
import { forgetPeople } from "../signed/peoplebrought.js";
import { busyAccount } from "../base/allowances.js";
import { HOME_PAGE, PAGE_SIZE, all, pageNumber, together } from "./data.js";
import { onThisDay } from "./facebook.js";
import { getSetting, getSettingStatement, SETTING, setSetting } from "../base/settings.js";
import { ownMove } from "../owner/owner.js";
import { friendAskingSql, friendSql, isQuiet, isWaitingForThem } from "../copies/predicates.js";
import { introductionsToShow } from "../friends/introductions.js";

// What friends' checks found (of this site, or of a friend's) is on Home as well as the Update page only when this is
// on. Off since 3.0.0 (Ste, 19 Dec 2026): Cloudflare changed how it fingerprints code twice in December, and every
// site that updated afterwards looked tampered with on its friends' Home pages. Back on once fingerprints worked out
// by each site (update/fingerprints.js) have proved themselves through a real change.
const CHECK_WARNINGS_ON_HOME = false;

// Home's one reminder (views/notices.js) that the site can look after itself, for an owner who didn't allow both lasting
// permissions: shown once the site is a few days old, and never again after "Not now" (settings look_after_reminded,
// checkadmin.js lookAfterLater).
const REMIND_AFTER_DAYS = 3;

/** What Home's reminder offers: {auto, checks, attempts} for the ones not allowed yet, or null for no reminder. */
async function lookAfterReminder(db, auto, grant, facts = null) {
  if ((auto.on || auto.problem) && (grant.on || grant.problem)) return null;
  const { seen, since } = facts ?? await lookAfterFacts(db);
  if (seen || !since || since > now() - REMIND_AFTER_DAYS * DAY) return null;
  return { auto: !auto.on && !auto.problem, checks: !grant.on && !grant.problem, attempts: grant.on ? [] : await checkAttempts(db) };
}

/**
 * What the reminder goes on, besides auto and grant: whether it's been put off, and when the first passkey was made.
 * Home looks it up alongside everything else rather than after.
 * @returns {Promise<{ seen: boolean, since: number | null }>}
 */
async function lookAfterFacts(db) {
  const [seen, first] = await db.batch([
    getSettingStatement(db, SETTING.lookAfterReminded),
    db.prepare("SELECT MIN(created_at) AS at FROM credentials"),
  ]);
  const since = /** @type {{ at: number | null } | undefined} */ (first.results?.[0])?.at ?? null;
  return { seen: Boolean(seen.results?.length), since };
}

/** Help's details to copy (errors.js): what went wrong lately, where the site runs, and which upload of it this is. */
export async function helpData(ctx) {
  return { errors: await recentErrors(ctx.db), hosting: selfHosted(ctx.env) ? "its own server" : "Cloudflare",
    versionId: ctx.env.VERSION?.id ? String(ctx.env.VERSION.id).slice(0, 8) : null };
}

/** The newest comments from everyone, marking what's new since this person last looked. */
export async function activity(ctx, params) {
  const { db, user } = ctx;
  const { rows, paging } = await latestComments(db, pageNumber(params), PAGE_SIZE);
  const seen = user.activity_seen_at ?? 0;
  // Seen, from the first page (one of the writes a loader may make: architecture.md): the router then shows no new
  // ones on the menu (routes.js renderArchive, markedSeen).
  const markedSeen = paging.page === 1;
  if (markedSeen) await db.prepare("UPDATE users SET activity_seen_at = ? WHERE id = ?").bind(now(), user.id).run();
  const items = rows.map((c) => ({ ...c, isNew: c.created_at > seen }));
  return { items, paging, markedSeen };
}

/**
 * Home's posts, newest first: the owner's own, friends' and groups', HOME_PAGE of them across all three, made before `before` (null: the newest); and the `before` for the page after (null: there's none).
 * Cut at the HOME_PAGE-th one's time, keeping every post made in that same second, so nothing falls between pages.
 */
async function homeStream(ctx, before = null) {
  const { db } = ctx;
  const take = HOME_PAGE + 1;
  const [own, friendOwn, groupOwn] = await Promise.all([
    ownItems(db, { limit: take, before }), // the owner's own posts, signed (items.js)
    friendItems(db, { limit: take, before }), // …and friends', kept here (friendcopies.js)
    // …and posts in the owner's groups, kept here (groupcopies.js), unless they've taken a group off Home.
    groupcopies.homeGroupPosts(ctx.env, { before, limit: take }),
  ]);
  const times = [...own, ...friendOwn].map((x) => Number(x.created_at)).concat(groupOwn.map((x) => x.item.created_at)).sort((a, b) => b - a);
  if (times.length <= HOME_PAGE) return { own, friendOwn, groupOwn, next: null };
  const cut = times[HOME_PAGE - 1];
  return { own: own.filter((x) => x.created_at >= cut), friendOwn: friendOwn.filter((x) => x.created_at >= cut),
    groupOwn: groupOwn.filter((x) => x.item.created_at >= cut), next: cut };
}

/** Home's friends' and groups' posts whose photo links run out or soon will, asked for again: whether any were. */
async function renewLinks(ctx, stream) {
  const [friends, groups] = await Promise.all([refreshLinks(ctx.env, ctx.url.origin, stream.friendOwn, { work: ctx.work }),
    attempt(ctx.env, "Renewing groups' photo links", groupcopies.refreshHomeGroupLinks(ctx.env, ctx.url.origin, stream.groupOwn), false)]);
  return friends || groups;
}

/**
 * Home: write something, then the owner's own posts written here and their friends' and groups' newest, together; and
 * beside them, anything that needs the owner (notices), their friends, and On this day. Everything's asked at once
 * (all read-only), so the page waits for the slowest friend's site or query, not for them all in turn.
 * Returns { stream, notices, friends, onThisDay, composer } (views/home.js homePage), or, for an older page,
 * { stream, older: true }.
 */
export async function home(ctx, params) {
  // An older page of Home (?before=<time>): its posts, and nothing else.
  const before = Number(params.get("before")) || null;
  if (before) {
    let older = await homeStream(ctx, before);
    if (await renewLinks(ctx, older)) older = await homeStream(ctx, before);
    return { stream: older, older: true };
  }
  // Before anything is read, two of the writes a loader may make (architecture.md, "What a loader may write"):
  await pullNew(ctx.env, ctx.url.origin); // friends whose signed posts this site has never had (friendpull.js)
  // The owner's birthday post, if it's due (birthdays.js): up the first time anyone looks on the day.
  await attempt(ctx.env, "Making the owner's birthday post", birthdayPostDue(ctx.env, ctx.url.origin));
  const { stream, notices, friends, onThisDay: memories, composer } = await together({
    stream: homeStream(ctx), // the owner's posts, friends' and groups': friends' asked for again below, after the page has gone
    notices: homeNotices(ctx),
    friends: homeFriends(ctx.db),
    onThisDay: onThisDay(ctx, 2),
    composer: together({
      audience: audienceChoices(ctx.db), // who a new post can be for: friends, and the owner's lists (audiences.js)
      knownLabels: ownLabels(ctx.db), // the owner's labels, to suggest as they write (public/static/labels.js)
    }),
  });
  // Friends' posts whose photo links run out or soon will, asked for again first (friendpull.js refreshLinks).
  const shown = (await renewLinks(ctx, stream)) ? await homeStream(ctx) : stream;
  startAfterHome(ctx);
  return { stream: shown, notices, friends, onThisDay: memories, composer };
}

/**
 * Home's friends: those shown (not gone quiet or refused: they're on Friends instead, friendcopies.js), of them the
 * ones whose sites haven't answered lately, and the ones the owner is waiting on to approve them.
 */
async function homeFriends(db) {
  const rows = await all(db, `SELECT * FROM connections WHERE ${friendSql()} ORDER BY name COLLATE NOCASE`);
  const shown = rows.filter((c) => !isQuiet(c));
  return { shown, unreachable: shown.filter((c) => c.missing_since), waiting: shown.filter(isWaitingForThem) };
}

/**
 * Everything on Home that needs the owner, or that they'd want to know: one object, by name (views/notices.js
 * homeNotices draws them). Self-hosted (hosting.js), there are no checks either way, nor automatic updates, nor a
 * Cloudflare account: those aren't asked for at all.
 */
async function homeNotices(ctx) {
  const { db, env } = ctx;
  const onCloudflare = !selfHosted(env);
  const autoNow = autoState(db); // automatic updates (auto.js): anything that needs the owner
  const found = await together({
    reportsWaiting: openCount(db), // comments friends have raised about the owner's posts, waiting to be looked at (reports.js)
    newDevices: newDevices(db, ctx.user),
    newNotifying: newPushDevices(db),
    // Not while automatic updates are on and still have time to install it themselves (update.js).
    securityFix: autoNow.then((auto) => securityFixWaiting(db, auto)),
    // Someone asking to be friends: approved (or not) from Home in one tap, as well as from Friends.
    asking: all(db, `SELECT id, origin, name, identity, invited_as, via_kind, via_name FROM connections WHERE ${friendAskingSql()}
      ORDER BY connected_at DESC LIMIT 3`),
    // Whoever has used an invite of the owner's since they last looked: friends already, so Home says who (connect.js).
    newFriends: all(db, `SELECT id, origin, name FROM connections WHERE ${friendSql()} AND via_kind = 'invite' ORDER BY connected_at DESC LIMIT 5`),
    // Friends introducing the owner to someone: asked (or not) from Home too (connect.js).
    introductions: introductionsToShow(db, { limit: 3 }).all().then((r) => r.results),
    recovered: recoveredHere(db, ctx.user), // got back in through Cloudflare, on this device (recover.js)
    // A change to the owner's identity waiting to take effect (keyroutes.js): shown until it does, or is cancelled.
    identityChange: identitySummary(env).then((identity) => identity?.pending ?? null),
    // The owner has moved away (owner.js ownMove): this site only says where now.
    moved: ownMove(db, ctx.url.origin).then((move) => (move?.done ? move : null)),
    // Friends moving, or moved and not yet followed here (identities.js, caller.js).
    friendsMoving: all(db, `SELECT c.name, i.moving_to, i.moving_at FROM connections c JOIN identities i ON i.person = c.identity
      WHERE ${friendSql("c")} AND i.moving_to IS NOT NULL AND i.moving_to != c.origin ORDER BY i.moving_at LIMIT 5`)
      .then((rows) => rows.map((r) => ({ name: String(r.name), moving_to: String(r.moving_to), moving_at: Number(r.moving_at),
        waiting: Number(r.moving_at) > now() }))),
    // Deletes and leaves not taken yet, and anything signed as the owner that their site never sent (sentchecks.js).
    sent: sentTrouble(db),
    // Home's line about friends' sites (views/notices.js friendsStatus), if the owner put it away as it is now.
    statusAway: getSetting(db, SETTING.friendsStatusAway).then((away) => away ?? ""),
    // For Home's one offer of notifications, in the home-screen app (public/static/notifications.js).
    pushKey: attempt(env, "Finding the push key", pushKey(env)),
    // Only on Cloudflare:
    auto: onCloudflare ? autoNow : null,
    // A friend's site that checked this one and found something; this one's checks of friends' sites that did (or
    // that their sites keep refusing): friendchecks.js.
    // What friends' checks found: on the Update page always, on Home only when CHECK_WARNINGS_ON_HOME.
    checkFailure: onCloudflare && CHECK_WARNINGS_ON_HOME ? lastFailure(db) : null,
    friendChecks: onCloudflare && CHECK_WARNINGS_ON_HOME ? friendCheckAlerts(db) : [],
    checkGrant: onCloudflare ? checkGrant(db) : {}, // a problem with it, if there is one
    lookAfterFacts: onCloudflare ? lookAfterFacts(db) : null,
    // The Cloudflare account busy (this site and its groups) on 3 days this week: said calmly (allowances.js).
    busy: onCloudflare ? busyAccount(env).catch(() => null) : null,
  });
  const { lookAfterFacts: facts, ...notices } = found;
  // The one reminder that the site can look after itself (keep up to date, let friends' sites check it), if it can't yet.
  const lookAfter = onCloudflare ? await lookAfterReminder(db, found.auto, found.checkGrant, facts) : null;
  return { ...notices, auto: notices.auto ?? { on: false }, lookAfter };
}

/** What Home starts once its page has gone (later.js background), each at most as often as its own file says. */
function startAfterHome(ctx) {
  const { env, work } = ctx;
  const origin = ctx.url.origin;
  // Friends' signed posts, asked for again after the page has gone (once an hour at most for each: friendcopies.js).
  background(env, work, "Pulling friends' posts", pullFriends(env, origin));
  // …and their profile pictures, whose links run out in a week (friendpull.js renewPictures).
  background(env, work, "Renewing friends' pictures", renewPictures(env, origin));
  // …and groups' (groupcopies.js), likewise.
  background(env, work, "Pulling groups' posts", groupcopies.pullGroups(env, origin));
  // …then what the owner sent elsewhere, checked with its hosts (sentchecks.js), once an hour at most.
  background(env, work, "Checking what was sent", checkSentRound(env, origin));
  // …and people only a friend or group that's gone had brought here, forgotten, once a day at most (peoplebrought.js).
  background(env, work, "Forgetting people nobody brought", forgetPeople(env));
  // …and what the owner has raised with friends or groups' admins, and what became of it (reports.js), hourly at most.
  background(env, work, "Checking what was reported", checkSentReports(env, origin));
}

/**
 * "Put it away" on Home's line about friends' sites not answering or without an identity yet (POST
 * /_admin/notices/friends-away): away until that changes.
 */
export async function putFriendsAway(request, env, url) {
  const fp = String((await request.formData().catch(() => null))?.get("fp") ?? "");
  if (/^[mu]\d{1,12}(,[mu]\d{1,12}){0,999}$/.test(fp)) {
    await setSetting(env.DB, SETTING.friendsStatusAway, fp).run();
  }
  return Response.redirect(`${url.origin}/`, 303);
}
