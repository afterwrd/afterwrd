// Everything a request to the site goes through, inside the site's own object, next to its database (index.js hands
// every request there, apart from an update's own steps, which it answers itself). Pages are built from the database,
// photos and videos come from the media store (/files/<sha256>), and the stylesheet and import scripts from
// public/static. Everything the owner imports arrives through /_admin/import. Every request comes through here first
// (run_worker_first), so nothing is reachable without a session, apart from sign-in, a Connect link, other sites'
// calls under /_p/ (calltable.js; friends' are signed: calls.js), and groups the owner's in, which carry a key
// (membership.js). A group's own Worker (with the secret GROUP_KEY) is afterwrd in group mode: it answers only its
// members' sites and invite links (groups.js), and serves nothing else at all.
import { withWork } from "./base/later.js";
import { contentSecurityPolicy, newNonce, withNonce } from "./base/nonce.js";
import { handleIdentity } from "./owner/wellknown.js";
import { testSlowSeconds } from "./signed/identitychain.js";
import { handleAdmin } from "./owner/admin.js";
import { renderArchive } from "./pages/routes.js";
import { currentUser } from "./owner/session.js";
import { handleAuth } from "./owner/auth.js";
import { handleCloudflare } from "./update/cloudflare.js";
import { handleConnectLink } from "./friends/connect.js";
import { handleGroupApi, handleJoinLink } from "./groupsite/groups.js";
import { testCloseSeconds } from "./copies/predicates.js";
import { HASH_RE } from "./base/media.js";
import { mediaStore } from "./base/objects.js";
import { handleGroupActions, handleMember } from "./groups/membership.js";
import { checkNewer, databaseIsNewer, ensureSchema, TooOld } from "./base/migrate.js";
import { messagePage } from "./views/pages.js";
import { keepError, logError, placeOf } from "./base/errors.js";
import { signedFor } from "./posts/share.js";
import { PUBLIC_APP, PUBLIC_FONT, PUBLIC_SIGNING, serveStatic, strangeWorker } from "./base/static.js";
import { redrawn } from "./redrawn.js";
import { onwardPage, onwardTab } from "./tabswitch.js";
import { htmlResponse, json } from "./base/util.js";
import { bodyBytes } from "./signed/calls.js";
import { callFor, cloudflareOnlyCall, GROUP_CALLS, SITE_CALLS } from "./calltable.js";
import { countRequest, testLimits } from "./base/limits.js";
import { chargeRequest, OverAllowance } from "./base/allowances.js";
import { handleLive } from "./base/live.js";
import { handlePush } from "./owner/push.js";
import { autoState, handleAutoConnect, handleAutoStep, health, runAuto } from "./update/auto.js";
import { handleChecksConnect } from "./update/checkgrant.js";
import { runFriendChecks } from "./update/friendchecks.js";
import { noteAddress, selfHosted } from "./base/hosting.js";
import { measure, measured, showTiming, timingHeader } from "./base/timing.js";
import { signingSetUp } from "./owner/owner.js";

export const HEADERS = {
  // Scripts only from this site's files, plus (set per answer in handle) the page's own, which carry its nonce
  // (nonce.js). The rest of the policy is there too.
  "Content-Security-Policy": contentSecurityPolicy(""),
  // Other sites never learn where a visitor came from. (Not "no-referrer": that makes browsers send
  // "Origin: null" on this site's own forms, which the cross-site check then refuses.)
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  // Hardening (security review 2026-11 W6): no other site's window keeps a handle on this one's; not framed, for
  // browsers that don't read the policy's frame-ancestors; and HTTPS only, which matters for a self-hosted site
  // (workers.dev is HTTPS-only in browsers already).
  "Cross-Origin-Opener-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": "max-age=31536000",
};

// What a self-hosted site doesn't have (hosting.js): automatic updates and Connect (/_auto, /_cloudflare), friends'
// checks both ways (/_admin/checks, and the protocol's check calls), and getting back in through Cloudflare
// (/_auth/recover). Updating (update.js) and starting groups (groupsites.js) say what to do instead.
// (The protocol's check calls are marked in calltable.js.)
const CLOUDFLARE_ONLY = /^\/(_auto|_cloudflare|_admin\/checks)(\/|$)|^\/_auth\/recover(\/|$)/;
// What the owner can still open before signing is set up (ownerRoute): setting it up, moving in (which brings an
// identity with it), Download everything and Update; and files, live updates and the rest that aren't pages.
const SIGNING_NOT_NEEDED = /^\/(_admin\/(keys|import\/move|export|update)|_cloudflare|_live|_push|_groups|files|static)(\/|$)/;

/**
 * One request, start to finish: in the site's object (outbox.js), whose env.DB is its own SQLite (sqlite.js), or, for
 * an update's own steps, in the Worker, with env.DB reaching that database through the object (index.js). Each request is timed (timing.js): the signed-in
 * owner's replies say how long went on the database and on other sites, and how many calls out were made, in a
 * Server-Timing header.
 */
export const handle = (request, env, work) => measure(async () => {
  noteAddress(request.url); // (hosting.js selfHosted)
  env = measured(env);
  if (env.ALLOW_LOCAL_SITES && env.TEST_SLOW_SECONDS) testSlowSeconds(Number(env.TEST_SLOW_SECONDS));
  if (env.ALLOW_LOCAL_SITES && env.TEST_CLOSE_SECONDS) testCloseSeconds(Number(env.TEST_CLOSE_SECONDS));
  testLimits(env);
  countRequest(); // today's usage (limits.js), for the busy-account warning
  const nonce = newNonce(); // for this answer's page, if it's one (nonce.js)
  let response;
  try {
    response = await withNonce(nonce, () => withWork(work, () => route(request, env, work)));
  } catch (error) {
    // A site past its allowance here today (allowances.js): refused until the day ends, and told when that is.
    if (error instanceof OverAllowance) response = json({ error: error.message, ...error.more }, 429);
    // A database too old for this version to update (migrate.js TooOld): refused, and nothing written to it, not even a note of the error.
    else if (error instanceof TooOld) response = withNonce(nonce, () => unavailable(request, error.message, { retryAfter: 3600 }));
    // A newer version may have changed the database under this one (migrate.js): say so, rather than fail.
    else if (await checkNewer(env)) response = withNonce(nonce, () => beingUpdated(request));
    // Anything else afterwrd didn't expect: kept, for the owner to copy from Help (errors.js), and said plainly.
    else {
      console.error(error); // whole, the one place: its stack says where, for the log (Help keeps the top of it)
      await keepError(env, placeOf(request.method, new URL(request.url).pathname), error);
      response = withNonce(nonce, () => wentWrong(request));
    }
  }
  // The rows this request read, charged to whoever it was from; counts saved now and then (allowances.js).
  await chargeRequest(env).catch((error) => logError("Counting", error));
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(HEADERS)) headers.set(name, value);
  headers.set("Content-Security-Policy", contentSecurityPolicy(nonce));
  const timing = timingHeader();
  if (timing) headers.set("Server-Timing", timing);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
});

/**
 * The daily run of automatic updates (auto.js), at the time set when they were turned on. Group Workers have none.
 * Then this site's checks of its friends' sites that are due (friendchecks.js).
 */
export async function daily(env) {
  if (env.GROUP_KEY) return;
  // A site with automatic updates on knows its workers.dev address (hosting.js selfHosted).
  if (env.HOSTING === "self") noteAddress((await autoState(env.DB).catch(() => ({})))?.origin);
  if (selfHosted(env)) return; // both jobs work through Cloudflare (hosting.js)
  await runAuto(env).then(async () => {
    const { on, origin } = await autoState(env.DB);
    // (On this computer a test can have every friend checked at once.)
    if (on && origin) await runFriendChecks(env, origin, { everyone: Boolean(env.ALLOW_LOCAL_SITES && env.TEST_CHECK_EVERYONE) });
  }).catch(async (error) => {
    logError("Daily run", error);
    await keepError(env, "the daily run", error);
  });
}

/**
 * What the site answers when something it didn't expect goes wrong: to a person, a page pointing at Help, where the
 * details can be copied; to anything else (another site, a page's own script), a JSON error.
 */
function wentWrong(request) {
  const page = request.method === "GET" && (request.headers.get("Accept") ?? "").includes("text/html");
  return page
    ? htmlResponse(messagePage("Something went wrong here. Try again in a moment. If it keeps happening, Help has details you can copy and send to whoever helps you with afterwrd.",
      { href: "/help#details", label: "Go to Help" }), 500)
    : json({ error: "Something went wrong on that site. Try again in a moment." }, 500);
}

/**
 * What an older version answers on a database a newer one has changed (migrate.js), while everyone's sent on to the
 * newer one: a page or a JSON error, and nothing written.
 */
function beingUpdated(request) {
  return unavailable(request, "This site is being updated. Try again in a few minutes.", { retryAfter: 120 });
}

/**
 * "Not just now" (503, with when to try again): a page with a way back for a browser, a JSON error for anything else.
 * `secure`: with HEADERS, for an answer given before `handle` can add them (the Worker's own, and the Outbox's while it moves).
 * @param {Request} request @param {string} message @param {{ retryAfter: number, secure?: boolean }} options
 */
export function unavailable(request, message, { retryAfter, secure = false }) {
  const headers = { ...(secure && HEADERS), "Retry-After": String(retryAfter), "Cache-Control": "no-store" };
  if ((request.headers.get("Accept") ?? "").includes("text/html")) {
    return new Response(String(messagePage(message, { href: "/", label: "Try again" })), {
      status: 503, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
  }
  return new Response(JSON.stringify({ error: message }), { status: 503, headers: { ...headers, "Content-Type": "application/json" } });
}

async function route(request, env, work) {
  const url = new URL(request.url);
  // A service worker this site didn't make: replaced by one that removes itself (static.js, security review M13).
  const stranger = strangeWorker(request, url);
  if (stranger) return stranger;
  await ensureSchema(env);
  // Only on a test site (ALLOW_LOCAL_SITES): something going wrong on purpose, to test what's kept of it (errors.js).
  if (env.ALLOW_LOCAL_SITES && url.pathname === "/_test/fail") throw new Error("Test failure asking https://bob.example/_p/items for sam@example.com");
  // On a newer version's database, only which version this is, an update's own steps (they only use settings), and the
  // stylesheet and fonts for the page saying so.
  if (url.pathname !== "/_version" && !/^\/(_auto|static)\//.test(url.pathname) && await databaseIsNewer(env)) return beingUpdated(request);
  // Other sites' calls (friends', members', groups'): bodies of 64 KB at most, refused before anything is read or
  // checked, so a stranger can't make the site read a body of any size. Read once here, so what follows can read it
  // again. Sign-in and checks too, which strangers reach: 64 KB is far more than either sends (security review 2026-11 L14).
  if (request.method === "POST" && /^\/_(p|member|group|auth|check)\//.test(url.pathname)) {
    const bytes = await bodyBytes(request);
    if (!bytes) return json({ error: "That's too big." }, 413);
    request = new Request(request, { body: bytes });
  }
  if (env.GROUP_KEY) return routeGroup(request, env, url);
  // The site's health, which the Worker asks for when an update waits on it (index.js version, auto.js health): the
  // migrations have run by now, as for every request, and a few typical reads. GET /_version itself (the Worker's
  // version id, which a friend's check compares with what Cloudflare says) is answered by index.js, on Cloudflare and
  // self-hosted alike, and never reaches here; so only its ?health=1 does.
  if (url.pathname === "/_version" && request.method === "GET") return json(await health(env));
  // Self-hosted (hosting.js), what works through Cloudflare isn't there: as if it didn't exist.
  if (selfHosted(env) && (CLOUDFLARE_ONLY.test(url.pathname) || cloudflareOnlyCall(url.pathname))) return new Response("Not found", { status: 404 });
  // The steps of an automatic update, asked for by the site's own daily run with a key only it has (auto.js).
  if (url.pathname.startsWith("/_auto/")) return handleAutoStep(request, env, url);
  if (url.pathname.startsWith("/_auth/")) return handleAuth(request, env, url);
  // A friend's Connect link, and their site asking to be friends: signed calls (connect.js).
  if (url.pathname.startsWith("/_connect/")) return handleConnectLink(request, env, url);
  // The owner's identity, public (identities.js).
  if (url.pathname === "/.well-known/afterwrd") {
    return (await handleIdentity(request, env, url)) ?? new Response("Not found", { status: 404 });
  }
  // Other sites' calls under /_p/ (calltable.js). Anything else asked there isn't here: a plain 404, never the sign-in
  // page (a 401 would read to a friend's site as "they've removed you", so a call added in a later release would look
  // like that to them).
  if (url.pathname.startsWith("/_p/")) {
    const call = callFor(SITE_CALLS, request.method, url.pathname);
    return call ? call.answer(request, env, url, work) : json({ error: "Not found." }, 404);
  }
  // A group the owner's in, calling with signed calls (groupmembers.js callMember).
  if (url.pathname.startsWith("/_member/")) return handleMember(request, env, url);
  const reading = request.method === "GET" || request.method === "HEAD";
  // The fonts are public, so the sign-in pages can use them too; they're open-licensed and say nothing about the site.
  if (reading && PUBLIC_FONT.test(url.pathname)) return serveStatic(request, env);
  // So is the signing code the sign-in page makes this browser's key with (static.js PUBLIC_SIGNING).
  if (reading && PUBLIC_SIGNING.test(url.pathname)) return serveStatic(request, env);
  // The home-screen app's manifest, icons and service worker are public too: phones fetch them without
  // the session, and they're the same for every site. The service worker may look after the whole site (scope "/").
  if (reading && PUBLIC_APP.test(url.pathname)) {
    const file = await serveStatic(request, env);
    if (url.pathname === "/static/app/push-sw.js") file.headers.set("Service-Worker-Allowed", "/");
    return file;
  }
  const signed = await signedFile(request, env, url);
  if (signed) return signed;

  const user = await currentUser(request, env);
  if (!user) {
    if (!reading) return new Response("Not signed in", { status: 401 });
    return Response.redirect(`${url.origin}/_auth/login?next=${encodeURIComponent(url.pathname + url.search)}`, 302);
  }
  // Every signed-in form and action is checked here, once: only this site's own pages may send them. (A browser always
  // says which site a POST, PUT or DELETE comes from, in Origin.) So no handler below needs to, or can forget to.
  if (!reading && request.headers.get("Origin") !== url.origin) return fromElsewhere(request);
  showTiming();
  // A form sent in place gets the page it's redrawn from in the same answer (redrawn.js).
  return redrawn(request, env, url, user, work, await ownerRoute(request, env, url, user, work));
}

/** A signed-in action sent from another site: refused, in the form its caller expects (JSON for the scripted steps). */
function fromElsewhere(request) {
  const message = "Request from another site";
  const wantsJson = /json/.test(`${request.headers.get("Content-Type") ?? ""} ${request.headers.get("Accept") ?? ""}`);
  return wantsJson ? new Response(JSON.stringify({ error: message }), { status: 403, headers: { "Content-Type": "application/json" } })
    : new Response(message, { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

/** The owner's own pages and actions, once signed in (actions only from this site's own pages: see route). */
async function ownerRoute(request, env, url, user, work) {
  const reading = request.method === "GET" || request.method === "HEAD";
  const [, top, rest] = url.pathname.split("/");
  // Until signing is set up the site has no identity, so it can't reach anyone: every page sends the owner to set it up
  // first (keyroutes.js), then on to where they were going. Setting up, moving in, Download everything and Update still open.
  if (reading && !SIGNING_NOT_NEEDED.test(url.pathname) && !(await signingSetUp(env.DB))) {
    return Response.redirect(`${url.origin}/_admin/keys?next=${encodeURIComponent(url.pathname + url.search)}`, 302);
  }
  // A tab switch passing through this page goes straight on (tabswitch.js).
  if (reading) {
    const onward = onwardTab(request, url);
    if (onward) return onwardPage(onward);
  }
  if (url.pathname === "/_admin" || url.pathname.startsWith("/_admin/")) return handleAdmin(request, env, url, user);
  // Connecting to Cloudflare, for updating and groups (an hour's token in a cookie; cloudflare.js).
  // Background access for automatic updates is a Connect of its own (auto.js).
  if (url.pathname.startsWith("/_cloudflare/auto-")) return (await handleAutoConnect(request, env, url)) ?? new Response("Not found", { status: 404 });
  // So is the read-only access friends' sites check this one with (friendchecks.js).
  if (url.pathname.startsWith("/_cloudflare/checks-")) return (await handleChecksConnect(request, env, url)) ?? new Response("Not found", { status: 404 });
  if (url.pathname.startsWith("/_cloudflare/")) return (await handleCloudflare(request, env, url)) ?? new Response("Not found", { status: 404 });
  if (url.pathname === "/_live") return handleLive(request, env, url, user, work);
  // This device saying yes or no to notifications about events (push.js).
  if (url.pathname.startsWith("/_push/")) return handlePush(request, env, url, user);
  if (url.pathname.startsWith("/_groups/")) return handleGroupActions(request, env, url);
  if (!reading) return new Response("Method not allowed", { status: 405 });

  if (top === "files" && HASH_RE.test(rest ?? "")) return serveFile(request, env, rest);
  if (top === "static") return serveStatic(request, env);
  return renderArchive(request, env, url, user, work);
}

// A photo or video a connected friend's site (or a group's member) was given a signed link to (share.js): no session
// needed until it expires, and only that one file. Null if the request isn't for one.
async function signedFile(request, env, url) {
  const [, top, rest] = url.pathname.split("/");
  if (!["GET", "HEAD"].includes(request.method) || top !== "files" || !HASH_RE.test(rest ?? "") || !url.searchParams.has("sig")) return null;
  const left = await signedFor(env, rest, url.searchParams);
  return left ? serveFile(request, env, rest, `private, max-age=${left}`) : new Response("This link has expired", { status: 403 });
}

// A group's own Worker: invite links, its members' sites, and its photos by signed link. Nothing else.
async function routeGroup(request, env, url) {
  // The group's identity, public, with its owner's (identities.js, groupidentity.js).
  if (url.pathname === "/.well-known/afterwrd") return (await handleIdentity(request, env, url)) ?? new Response("Not found", { status: 404 });
  if (url.pathname.startsWith("/_join/")) return handleJoinLink(request, env, url);
  if (url.pathname.startsWith("/_group/")) return handleGroupApi(request, env, url);
  // Members' calls under /_p/, and the unsigned report check (calltable.js).
  const call = callFor(GROUP_CALLS, request.method, url.pathname);
  if (call) return call.answer(request, env, url, null);
  const signed = await signedFile(request, env, url);
  if (signed) return signed;
  if (request.method === "GET" && PUBLIC_FONT.test(url.pathname)) return serveStatic(request, env);
  return htmlResponse(messagePage("This is an afterwrd group. Its members open it from their own afterwrd sites.",
    { href: "https://afterwrd.app/", label: "About afterwrd" }), 404);
}

// A file's address is its contents' hash, so it can be cached for good (or, through a signed link, while it lasts).
async function serveFile(request, env, hash, cacheControl = "private, max-age=31536000, immutable") {
  const stored = await mediaStore(env, hash).fetch(new Request(`https://media/${hash}`, {
    method: request.method,
    headers: ["Range", "If-None-Match"].filter((h) => request.headers.has(h)).map((h) => [h, request.headers.get(h)]),
  }));
  const response = new Response(stored.body, stored);
  if (stored.ok || stored.status === 304) response.headers.set("Cache-Control", cacheControl);
  return response;
}
