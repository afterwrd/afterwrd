// Home, Notifications and Help (routes.js).
import { birthdayPostDue } from "../birthdays.js";
import { audienceChoices } from "../friendlists.js";
import { attempt, background, recentErrors } from "../errors.js";
import { friendItems, pullFriends, pullNew, refreshLinks, renewPictures } from "../friendcopies.js";
import { checkSentReports, openCount } from "../reports.js";
import { ownItems, ownLabels } from "../items.js";
import { latestComments } from "./comments.js";
import * as groups_ from "../groupcopies.js";
import { newDevices } from "../admin.js";
import { identitySummary } from "../keys.js";
import { recoveredHere } from "../recover.js";
import { newPushDevices, pushKey } from "../push.js";
import { securityFixWaiting } from "../update.js";
import { autoState } from "../auto.js";
import { checkGrant, friendCheckAlerts, lastFailure, lookAfterFacts, lookAfterReminder } from "../friendchecks.js";
import { selfHosted } from "../hosting.js";
import { now } from "../util.js";
import { startBackStamp } from "../backstamp.js";
import { checkSentRound, sentTrouble } from "../sentchecks.js";
import { forgetPeople } from "../identities.js";
import { busyAccount } from "../allowances.js";
import { HOME_PAGE, PAGE_SIZE, all, pageNumber } from "./data.js";
import { onThisDay } from "./facebook.js";
import { getSetting, hasSetting, SETTING } from "../settings.js";
import { ownMove } from "../owner.js";
import { friendAskingSql, friendReachedSql, friendSql } from "../predicates.js";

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
  if (paging.page === 1) {
    await db.prepare("UPDATE users SET activity_seen_at = ? WHERE id = ?").bind(now(), user.id).run();
    ctx.activitySeen = true;
  }
  const items = rows.map((c) => ({ ...c, isNew: c.created_at > seen }));
  return { items, paging };
}

// Introductions from friends still here, to people the owner isn't connected with (or asking) yet (connect.js). Not
// one a friend passed on for someone asking (ask-through): their request follows it at once.
export const INTRODUCTION_DAYS = 60;
export const INTRODUCTIONS_SQL = `SELECT i.id, i.origin, i.name, i.note, c.name AS by_name FROM introductions i
      JOIN connections c ON c.id = i.connection_id AND ${friendReachedSql("c")}
      WHERE i.created_at > ? AND i.asked IS NULL AND i.dismissed_at IS NULL AND NOT EXISTS (SELECT 1 FROM connections k WHERE k.origin = i.origin AND k.connected_at IS NOT NULL)
      ORDER BY i.created_at DESC`;

/**
 * Home: write something, then the owner's own posts written here and their friends' newest, together. Everything's
 * asked at once (all read-only), so the page waits for the slowest friend's site or query, not for them all in turn.
 */
/**
 * Home's posts, newest first: the owner's own, friends' and groups', HOME_PAGE of them across all three, made before `before` (null: the newest); and the `before` for the page after (null: there's none).
 * Cut at the HOME_PAGE-th one's time, keeping every post made in that same second, so nothing falls between pages.
 */
async function homeStream(ctx, before = null) {
  const { db } = ctx;
  const take = HOME_PAGE + 1;
  const [own, friendOwn, groupOwn] = await Promise.all([
    ownItems(db, { limit: take, before }), // afterwrd 2: the owner's own posts, signed (items.js)
    friendItems(db, { limit: take, before }), // …and friends', kept here (friendcopies.js)
    // …and posts in the owner's groups, kept here (groupcopies.js), unless they've taken a group off Home.
    groups_.homeGroupPosts(ctx.env, { before, limit: take }),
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
    attempt(ctx.env, "Renewing groups' photo links", groups_.refreshHomeGroupLinks(ctx.env, ctx.url.origin, stream.groupOwn), false)]);
  return friends || groups;
}

export async function home(ctx, params) {
  const { db } = ctx;
  // An older page of Home (?before=<time>): its posts, and nothing else.
  const before = Number(params.get("before")) || null;
  if (before) {
    let older = await homeStream(ctx, before);
    if (await renewLinks(ctx, older)) older = await homeStream(ctx, before);
    return { ...older, onThisDay: [], older: true };
  }
  await pullNew(ctx.env, ctx.url.origin); // friends whose signed posts this site has never had (friendcopies.js)
  // The owner's birthday post, if it's due (birthdays.js): up the first time anyone looks on the day.
  await attempt(ctx.env, "Making the owner's birthday post", birthdayPostDue(ctx.env, ctx.url.origin));
  const knownLabels = await ownLabels(db); // the owner's labels, to suggest as they write (public/static/labels.js)
  const [stream, friendRows, onThisDayPosts, newDevicesFound, newNotifying, securityFix, auto, checkFailure,
    friendChecks, checkGrantState, asking, introductions, recovered, lookAfterFound, archiveDropped, identity, gone, movingRows, sent, busy, audience] = await Promise.all([
    homeStream(ctx), // the owner's posts, friends' and groups': friends' asked for again below, after the page has gone
    // Friends: whose site has gone quiet or said no (friendcopies.js gone) shows on Friends instead of Home.
    all(db, `SELECT * FROM connections WHERE ${friendSql()} ORDER BY name COLLATE NOCASE`),
    onThisDay(ctx, 2),
    newDevices(db, ctx.user),
    newPushDevices(db),
    // Not while automatic updates are on and still have time to install it themselves (update.js).
    autoState(db).then((auto) => securityFixWaiting(db, auto)),
    autoState(db), // automatic updates (auto.js): anything that needs the owner
    lastFailure(db),
    friendCheckAlerts(db),
    checkGrant(db),
    // Someone asking to be friends: approved (or not) from Home in one tap, as well as from Friends.
    all(db, `SELECT id, origin, name, identity, invited_as, via_kind, via_name FROM connections WHERE ${friendAskingSql()}
      ORDER BY connected_at DESC LIMIT 3`),
    // Friends introducing the owner to someone: asked (or not) from Home too.
    all(db, `${INTRODUCTIONS_SQL} LIMIT 3`, [now() - INTRODUCTION_DAYS * 86400]),
    recoveredHere(db, ctx.user), // got back in through Cloudflare, on this device (recover.js)
    selfHosted(ctx.env) ? null : lookAfterFacts(db),
    // The Facebook archive was too big to move into the site's own object (sitecopy.js): import it again.
    hasSetting(db, SETTING.archiveDropped),
    // A change to the owner's identity waiting to take effect (keys.js): shown until it does, or is cancelled.
    identitySummary(ctx.env),
    // The owner has moved away (owner.js ownMove): this site only says where now.
    ownMove(db, ctx.url.origin),
    // Friends moving, or moved and not yet followed here (identities.js, calls.js).
    all(db, `SELECT c.name, i.moving_to, i.moving_at FROM connections c JOIN identities i ON i.person = c.identity
      WHERE ${friendSql("c")} AND i.moving_to IS NOT NULL AND i.moving_to != c.origin ORDER BY i.moving_at LIMIT 5`),
    // Deletes and leaves not taken yet, and anything signed as the owner that their site never sent (sentchecks.js).
    sentTrouble(db),
    // The Cloudflare account busy (this site and its groups) on 3 days this week: said calmly (allowances.js).
    busyAccount(ctx.env).catch(() => null),
    // Who a new post can be for: friends, and the owner's lists (friendlists.js).
    audienceChoices(db),
  ]);
  // Friends' posts whose photo links run out or soon will, asked for again first (friendcopies.js refreshLinks).
  const { own, friendOwn, groupOwn, next } = (await renewLinks(ctx, stream)) ? await homeStream(ctx) : stream;
  const identityChange = identity?.pending ?? null;
  const moved = gone?.done ? gone : null;
  // Home's line about friends' sites (views/home.js friendsStatus), if the owner put it away as it is now.
  const statusAway = (await getSetting(db, SETTING.friendsStatusAway)) ?? "";
  const friendsMoving = movingRows.map((r) => ({ name: String(r.name), moving_to: String(r.moving_to), moving_at: Number(r.moving_at),
    waiting: Number(r.moving_at) > now() }));
  // Friends' signed posts, asked for again after the page has gone (once an hour at most for each: friendcopies.js).
  background(ctx.env, ctx.work, "Pulling friends' posts", pullFriends(ctx.env, ctx.url.origin));
  // …and their profile pictures, whose links run out in a week (friendcopies.js renewPictures).
  background(ctx.env, ctx.work, "Renewing friends' pictures", renewPictures(ctx.env, ctx.url.origin));
  // …and signed groups' (step 6c: groupcopies.js), likewise.
  background(ctx.env, ctx.work, "Pulling groups' posts", groups_.pullGroups(ctx.env, ctx.url.origin));
  // …then what the owner sent elsewhere, checked with its hosts (sentchecks.js), once an hour at most.
  background(ctx.env, ctx.work, "Checking what was sent", checkSentRound(ctx.env, ctx.url.origin));
  // …and stamping what the owner signed before stamps, if it's due (backstamp.js).
  background(ctx.env, ctx.work, "Stamping what was signed before stamps", startBackStamp(ctx.env));
  // …and people only a friend or group that's gone had brought here, forgotten, once a day at most (identities.js).
  background(ctx.env, ctx.work, "Forgetting people nobody brought", forgetPeople(ctx.env));
  // …and what the owner has raised with friends or groups' admins, and what became of it (reports.js), hourly at most.
  background(ctx.env, ctx.work, "Checking what was reported", checkSentReports(ctx.env, ctx.url.origin));
  // Comments friends have raised about the owner's posts, waiting to be looked at: one quiet line (reports.js).
  const reportsWaiting = await openCount(db);
  // For Home's one offer of notifications, in the home-screen app (public/static/notifications.js).
  const notifyKey = await attempt(ctx.env, "Finding the push key", pushKey(ctx.env));
  // Self-hosted (hosting.js), there are no checks either way, nor automatic updates: nothing about them on Home.
  if (selfHosted(ctx.env)) {
    return { own, friendOwn, groupOwn, next, onThisDay: onThisDayPosts, friends: friendRows, reportsWaiting, audience, knownLabels,
      newDevices: newDevicesFound, newNotifying, securityFix, recovered, asking, introductions, archiveDropped, identityChange, moved, friendsMoving, sent, statusAway, pushKey: notifyKey };
  }
  return {
    own, friendOwn, groupOwn, next, onThisDay: onThisDayPosts, friends: friendRows, reportsWaiting, audience, knownLabels,
    newDevices: newDevicesFound, newNotifying, securityFix, auto, recovered, identityChange, moved, friendsMoving, sent, statusAway,
    pushKey: notifyKey,
    // A friend's site that checked this one and found something; this one's checks of friends' sites that did (or
    // that their sites keep refusing): friendchecks.js.
    checkFailure, friendChecks,
    checkGrant: checkGrantState, // a problem with it, if there is one
    // The one reminder that the site can look after itself (keep up to date, let friends' sites check it), if it can't yet.
    lookAfter: await lookAfterReminder(db, auto, checkGrantState, lookAfterFound),
    asking, introductions, archiveDropped, busy,
  };
}
