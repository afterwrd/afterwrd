# How the site's code is put together

afterwrd uses no framework: plain JavaScript on the server (a Cloudflare Worker, or workerd when self-hosted) and in
the browser. It does follow a small set of rules, though, and keeping to them is what keeps the code easy to change.
This page writes them down. Read it before adding a page or an action.

The short version:

1. **Loaders** gather a page's data and return it as plain data.
2. **Views** turn that data into HTML. They read nothing and change nothing.
3. **Actions** change things. They take plain values, return plain results, and throw a `Refusal` when they won't.
4. **The browser** adds to pages that already work without it, through a few `data-` attributes.

The rest of this page explains each rule, why it's there, and where the code doesn't follow it.

## A request, from the top

[`src/index.js`](../worker/src/index.js) is only the front door: it hands each request to the site's own object
(`Outbox`, in [`src/base/outbox.js`](../worker/src/base/outbox.js)), which holds the database, so a page's queries are made right
next to the data. (Updates and the daily run are the exception: the Worker answers them itself, outside the object,
reaching the database through it, as switching versions restarts the object. So is `GET /_version`, the Worker's
own version id: only its `?health=1` part is asked of the object.) The object passes the request to `route` in
[`src/app.js`](../worker/src/app.js), which checks its address, top to bottom:

- **Public and machine-to-machine routes:** `/_auth/` (passkeys), `/f/` and `/_connect/` (invites),
  `/.well-known/afterwrd` (the owner's identity), `/_p/` (other sites' calls: one table,
  [`src/calltable.js`](../worker/src/calltable.js), says which handler answers each), `/_member/` (groups the
  owner's in), the public parts of `/static/` (fonts, the signing code, the home-screen app), and signed
  `/files` links. A new call under `/_p/` is a row in that table (and in PROTOCOL.md's "every call").
- **A group site** (`env.GROUP_KEY` is set) runs the same code but answers only the group routes (`routeGroup`, and
  `calltable.js`'s group table for `/_p/`).
  Nobody signs in to a group site. Members use it from their own sites.
- **The owner's own pages and actions** (`ownerRoute`). This part needs a session. Each POST, PUT and DELETE is
  checked **once, here**: the browser must say it came from this site's own address (`Origin`), or it's refused.
  Handlers further down don't repeat the check, and nobody can forget it.

Most of what the owner sees goes through `renderArchive` in
[`src/pages/routes.js`](../worker/src/pages/routes.js). The other signed-in areas (`/_admin`, `/_cloudflare/`,
`/_push/`, `/_groups/`, and so on) have a handler each, which follows the action rules below.

## Where things are

`worker/src/` is in folders by area. A file's name says what it's about, and is unique outside `views/` and `pages/`
(where a loader and its view share a name). Every file in `src/` is listed here: `npm run check` fails if one is
missing (`scripts/where.mjs`), so when you add, move or rename a file, add its line too.

**At the top: the front door and the router.**
- `index.js`: the Worker's front door: hands every request to the site's own object, apart from updates, answered here.
- `app.js`: everything a request goes through inside the site's object: headers, the one `Origin` check, the routes.
- `calltable.js`: which `/_p/` calls other sites may make, one table for a person's site and one for a group's.
- `redrawn.js`: a form sent in place gets the page it redraws in the same answer (`Afterwrd-Redraw`).
- `tabswitch.js`: going from one header tab to another keeps Home as the page back goes to.

**`base/`: knows nothing of features.** The database, the objects, limits and small helpers.
- `util.js`: small helpers used all over: answers, `pageData`, `Refusal`, time, text, hashing, ids, cookies.
- `errors.js`: what went wrong lately, kept for the owner to see.
- `later.js`: work to finish after the answer has gone (the request's `waitUntil`).
- `nonce.js`: which scripts a page may run (the Content-Security-Policy's nonce).
- `static.js`: the files in `public/`, each checked against the release before it's sent.
- `live.js`: what's changed since an open page loaded (`/_live`).
- `sqlite.js`: the site's database, in its own object's SQLite, with D1's interface.
- `routes.js`: a table of routes over named functions (`answerFrom`).
- `migrate.js`: brings the database up to date; knows a database too old or too new for this version.
- `statements.js`: how a migration file is split into statements.
- `settings.js`: the `settings` table, with every key the site uses named once.
- `objects.js`: how the site reaches its own Durable Objects, and the one check they make of callers.
- `outbox.js`: the Durable Object class: the site's database object, and notes waiting to go to other sites.
- `media.js`: photos and videos, stored by their SHA-256 in Durable Objects.
- `limits.js`: limits that go by time, and shared caps.
- `testing.js`: every test hook (stand-ins for Cloudflare and GitHub, shorter times, smaller limits), listed in its header; no hook is read anywhere else.
- `allowances.js`: what other sites may ask of this one in a day.
- `counted.js`: "count, then write, in one statement" for the log tables.
- `timing.js`: how long a request waited on the database and other sites, for the owner's browser tools.
- `hosting.js`: where the site runs (Cloudflare, or a server of its own) and what differs.
- `version.js`: what a version looks like, and which of two is newer.

**`signed/`: the signed layer every site speaks** (PROTOCOL.md sections 2 to 6; see "The signed layer" below).
- `identitychain.js`: reading a chain of identity documents: who may sign what, and from when. Pure checks.
- `identities.js`: other people's identities as this site learns them.
- `peoplebrought.js`: people a friend's or group's site brings here, checked and within quotas, and forgetting them.
- `callerkeys.js`: the hosting key a caller signs a call with, known or fetched (within limits).
- `profiles.js`: signed profiles (names): checking one, keeping the newest.
- `delegations.js`: writers' browser keys, as records arriving here are checked against them, and kept once used.
- `recordcheck.js`: checking a record wherever it arrives, and the stamps sites put on what they pass on.
- `lists.js`: an item's list of records, its running head, and the rules for what may go on it.
- `listhost.js`: the host's side: taking a record onto a list, reading a list back, where a reader's next ask starts
  (`pageEnd`), and the identities and delegations sent so a reader can check what it's given.
- `listentry.js`: a note's entry with the host's receipt: built by `entryNote`, checked by `entryOnList`.
- `hostroutes.js`: what a person's site and a group's answer alike on `/_p/`: a post's list, and what became of a writer's records.
- `hostedanswers.js`: what a host tells a writer about their own records there (the checks `sentchecks.js` asks for).
- `signedcalls.js`: signing and checking a call between sites with the caller's hosting key.
- `calls.js`: making signed calls about the owner to other sites, and what their errors mean (busy, behind, a duplicate).
- `caller.js`: answering them: who's calling (a friend's site, any site with a reason to, one known here already).
- `sites.js`: other sites' addresses, reading what they answer, and the few unsigned calls.
- `names.js`: names as the owner here knows people, and for those who wrote on the owner's items (`namesFor`).

**`owner/`: the owner.** Signing in, devices, keys, recovery and their phone.
- `auth.js`: passkey sign-in: the `/_auth/` routes, first-run setup, registering a passkey, signing in.
- `session.js`: the owner's sessions: the signed-in owner, starting one, signing out.
- `passkeycheck.js`: checking what one of the owner's passkeys here answered (signing in, and opening the diary).
- `challenge.js`: the single-use challenge a passkey signs, in a cookie this site signs.
- `redirects.js`: `safeNext`/`backTo`, which every redirect from something sent goes through.
- `admin.js`: the owner's area (`/_admin`): the table of its routes.
- `wellknown.js`: the owner's identity, public at `/.well-known/afterwrd`.
- `devices.js`: Your devices: passkeys, device links, signing out everywhere, Home's new-device notice.
- `keyroutes.js`: the owner's keys: the routes and flows that set them up and change them (`/_admin/keys…`).
- `hostingkey.js`: the site's hosting key: made, read, replaced, and stamping what the owner sends with it.
- `browserkeys.js`: the owner's browser keys (delegations): made at sign-in, checked in order, kept.
- `ownchain.js`: the owner's identity chain (and a group site's): the next document, and adding one.
- `owner.js`: who the owner is, as this site keeps it: the readers every request leans on.
- `ownerheader.js`: the owner as the header on their own pages shows them (`headerMe`), for every owner page.
- `recover.js`: getting back in without a passkey, through the Cloudflare account.
- `servertools.js`: the owner's commands on a server of their own (a device link, getting back in), run by the site itself.
- `push.js`: notifications on the owner's phones and computers, for events and mentions only.
- `webpush.js`: Web Push itself: sending to a device's push service.
- `buzz.js`: how many mentions may reach the owner's phones.

**`posts/`: the owner's posts, photos and events**, and what friends see of them.
- `items.js`: the owner's own signed posts: taking a new one, and records on them (the route that calls both).
- `itemlist.js`: an item as its list says it is: a record read, a row worked out again, comments as pages show them.
- `itemkinds.js`: polls and events as signed items: the rules a host checks, and the checks a record on any item gets
  before it's taken (`wordsRefused`, `kindPlan`), the same for the owner's items and a group's.
- `polls.js`: polls: checking one, and counting choices.
- `events.js`: the owner's events: reading a form for the browser to sign.
- `calendar.js`: the event model for every kind of site: fields, dates, repeats, calendars.
- `birthdays.js`: birthdays: letting friends know, and the birthday post.
- `birthdaypage.js`: the owner's birthday page, and the calls its script makes.
- `diary.js`: the diary: posts for nobody but the owner, locked in their browser.
- `likes.js`: likes on posts and photos.
- `photos.js`: photos and albums made here, and choosing a profile picture and cover.
- `photofiles.js`: the photos the owner adds, shared by posts and albums.
- `share.js`: what this site shows a friend's site of the owner's Facebook archive and albums, and photo links.

**`friends/`: being friends.**
- `connect.js`: making friends: invites and asking without one, and the owner's Friends routes.
- `invites.js`: what an invite looks like, as a link and as a code, and reading one however it was pasted or typed.
- `introductions.js`: introductions, from and between friends, and who may ask to be friends without a link.
- `friendship.js`: a friendship: asking, approving or declining, removing, renaming, linking to Facebook.
- `friendcalls.js`: what a friend's site may ask of this one besides posts and notes.
- `friendhost.js`: what this site tells friends' sites about the owner's signed posts.
- `friendcopies.js`: friends' signed posts as this site keeps and checks them, and reads them for pages.
- `friends.js`: a friend's row here: finding a friend by id, and remembering their picture.
- `newaddress.js`: a friend whose site has moved, called at its new address from then on.
- `friendpull.js`: pulling a friend's site: their newest posts, older ones, photo links and pictures renewed.
- `audiences.js`: the owner's friend lists, for choosing who sees a post.
- `blocks.js`: blocking, by key.
- `mutes.js`: muting, by key, lighter than blocking.
- `peoplelists.js`: what blocking and muting share: a list of people set aside by key.
- `sentchecks.js`: what became of what the owner sent elsewhere.
- `forgetting.js`: what this site forgets when a friend goes.

**`copies/`: shared by friends and groups.** What this site keeps of other sites, and the notes between them.
- `threads.js`: conversations as this site checked them, so opening one again asks only for what's new.
- `readthread.js`: a friend's or a group's post opened: its list read from their site and checked, the copy and what's
  kept of it touched only for the source whose post it is.
- `notes.js`: notes between sites about signed posts, so a site hears of something new without asking.
- `notices.js`: what the owner is told on Notifications and their phones; `keepNotice` holds every notice's limits.
- `notesin.js`: what notes from friends and groups do alike once checked: a post gone, an event changed or called off.
- `receipts.js`: mention receipts: the host's receipt for a comment that mentions someone, sent on to them to check.
- `relay.js`: what the owner signs for a friend's or a group's site, checked and passed on: only what they signed leaves.
- `copies.js`: other sites' posts as this site keeps them, the same for friends and groups: keep (a page at a time,
  `keepPage`), allowance, trim.
- `shown.js`: those copies read back for a page, a friend's and a group's alike: names, blocked, muted, liked, lists.
- `sources.js`: where a copy came from, a friend's site or a group's, as one plain object (a Source).
- `predicates.js`: the SQL conditions on friends' and groups' rows that many files ask, named once.

**`groupsite/`: what runs as a group's own Worker.**
- `groups.js`: a group's Worker (group mode): its routes, claiming it, the invite link, who's in it, and closing.
- `groupstate.js`: the group as its own site's code reads it: its row, who runs it, what members' sites are told of
  it, and whether it has gone.
- `groupidentity.js`: a group's identity, owned by the person who made it.
- `groupmembers.js`: the group's signed members list, on the group's own site.
- `memberrules.js`: the rules of a members list.
- `groupposts.js`: a group's posts as signed items, on the group's own site.
- `grouphost.js`: the group's site as host: who it is, who may act on its posts, admins' proofs, clearing up.
- `groupnotes.js`: the notes a group's site sends about its posts, and to whom.
- `groupphotos.js`: photos in a group's posts, copied from the member's site, and the room they may take.
- `groupalbums.js`: a group's albums: listing, making, renaming and deleting them.
- `reports.js`: "Tell the admins" and "Tell Ann": raising something with whoever runs a space.

**`groups/`: this person's groups, from their own site.**
- `membership.js`: groups from a person's site: reading them, joining, admin calls.
- `groupparse.js`: what a group's site says about itself and its members, read as untrusted data.
- `groupjoin.js`: what the owner signs about a group's members list.
- `groupcopies.js`: a group's signed posts as this site keeps and checks them.
- `groupnotesin.js`: notes from a group the owner is in: new posts, comments, event changes, reports, closing.
- `groupsites.js`: starting a group: making its Worker in the owner's Cloudflare account.

**`update/`: the code itself.** Releases, updating, installing and checks.
- `update.js`: the Update page's work: installing a newer release over this one.
- `auto.js`: automatic updates, for the site and its groups, put back if they don't work.
- `latest.js`: which release is newest, whether this site or its groups are behind, and whether a security fix waits.
- `autoconnect.js`: turning automatic updates on, and the background grant they run on.
- `autostate.js`: what automatic updates keep, the one-run-at-a-time lock, and how long a release waits.
- `selfcall.js`: a long job's steps as requests to this site's own address, and the key they carry.
- `switch.js`: making a new version live carefully, and the health checks it waits on.
- `cloudflareapi.js`: calling Cloudflare's API: a client that only reads, and one that can change things too.
- `deploy.js`: installing or updating a Worker; recognising afterwrd's Workers.
- `cloudflare.js`: Cloudflare's sign-in (OAuth with PKCE): the link to its Allow page, and swapping a code for a token.
- `connectflow.js`: connecting to Cloudflare, one flow for every way of doing it, with the guards all of them need.
- `hourtoken.js`: the owner's Connect: an hour's token, in a cookie, for updating and groups.
- `lastinggrant.js`: a lasting permission from Cloudflare: never wider than asked, refreshed one at a time.
- `releases.js`: the signed list of releases, and checking it.
- `checks.js`: checking a friend's site: the code and setup it runs.
- `checkgrant.js`: friends' checks, the site checked: the grant, tokens handed out, what friends' sites said they found.
- `friendchecks.js`: friends' checks, the checking site: who's checked when, each check's steps, what it found.
- `checkadmin.js`: the owner's buttons for checks.
- `findings.js`: what a check can find, one row a kind: its code, the words the site checked is told, the verdict.
- `fingerprints.js`: the fingerprints this site has seen Cloudflare give signed releases in its own account, which friends'
  checks accept besides the signed one (Cloudflare changes how it works them out now and then).
- `friendversions.js`: which release each friend's site runs.

**`move/`: downloads, imports and moving a site.**
- `export.js`: Download everything: the rows, a page at a time, for the browser to zip.
- `importer.js`: the Facebook import, sent by the browser a section at a time.
- `uploads.js`: checking the rows either of these is sent, and putting them in their tables.
- `move.js`: Bring everything over: another afterwrd site's download, taken in whole.
- `movein.js`: moving a site with its identity: the new site's side, and the old site's answer.
- `facebookfriends.js`: reading a friend's shared Facebook archive and albums from their site.

**`pages/`: the owner's page loaders** (rule 1 below). `routes.js` lists every page.
- `routes.js`: the `ROUTES` table and the frame every page is drawn in.
- `data.js`: what the loaders share: page sizes, queries, `together()`.
- `home.js`: Home, and what it starts in the background.
- `facebook.js`: the Facebook download's pages, Posts and Photos.
- `items.js`: the owner's own items as pages draw them, for every page that shows them.
- `posts.js`: a post's own page, the owner's or a friend's.
- `thread.js`: what a friend's post page and a group's share: its comments, a poll counted again, a photo's page, an
  event's calendar file.
- `friends.js`: Friends, the owner's lists, and a friend's page.
- `groups.js`: Groups and Events: the list, a group's pages, joining and making one.
- `notifications.js`: the Notifications page's list.

**`views/`: drawing** (rule 2 below). They read nothing and change nothing.
- `html.js`: the `html` template, which escapes everything unless it's `raw()`.
- `layout.js`: the frame every signed-in page is drawn in (`pageDocument`, `page`, `ownerPage`).
- `nav.js`: the header: logo, main menu, the owner's picture.
- `assets.js`: each script's and stylesheet's address, fingerprint and integrity value.
- `parts.js`: what several pages share: post and comment cards, threads, menus, polls, pagers.
- `format.js`: formatting dates, text and links.
- `icons.js`: the icons, as inline SVG.
- `sign.js`: the `data-sign-*` attributes of a form the browser signs.
- `home.js`: Home, Memories and Add to home screen.
- `notices.js`: Home's notices.
- `facebook.js`: the Facebook download's pages and Posts.
- `items.js`: signed posts as pages show them.
- `friends.js`: Friends and a friend's page.
- `connections.js`: adding and introducing friends.
- `groups.js`, `grouphead.js`: a group's pages, and the head each of them has.
- `events.js`: events, their answers and the calendars.
- `birthday.js`: the owner's birthday choices.
- `photos.js`: adding photos to an album, choosing a picture or cover.
- `notifications.js`: the Notifications page.
- `reports.js`: telling whoever runs a space, and what's been raised.
- `devices.js`: Your devices.
- `checks.js`: how a friend's check of a site is shown.
- `update.js`: the Update page.
- `cloudflare.js`: the site's own pages before and after Cloudflare's Allow page.
- `import.js`, `export.js`: the import, move and download pages.
- `help.js`: Help, on every site and on afterwrd.app.
- `pages.js`: the only pages for people who aren't signed in.

**Beside `src/`:**
- `worker/central/`: afterwrd.app and the installer (its own Worker; imports a few files from `src/`).
- `worker/selfhost/`: running sites on a server of your own (its README says how).
- `worker/public/static/`: the browser's scripts and styles: `ui/` for every page (from `data-` attributes),
  `pages/` for scripts only one page loads (the ones moved out of `views/` so far; a new one goes there),
  `import/`, `export/` and `invite/` (sending one, and its QR code) for those pages, `app/` for the home-screen app, and libraries such as `signed.js`,
  `records.js` and `activity.js` that the Worker imports too.
- `worker/migrations/`: the database's changes, starting from `0000_baseline.sql`.
- `worker/scripts/`: releasing and signing, checks run by `npm run check`, and tools for the owner.
- `worker/test/`: `quick.sh` (seconds) and `e2e/run.sh` (several sites talking to each other).

## The signed layer

Everything people write (posts, comments, edits, deletes, votes, answers, likes, joins) is a signed record, and every
site checks what it's given rather than trusting whoever passed it on. The pieces, and where each is specified:

- **An identity** (PROTOCOL.md 4; `signed/identitychain.js`, `signed/identities.js`, `owner/keyroutes.js`): a person's
  id is the fingerprint of their first identity document; later documents, each signed with their passkeys, add and
  remove keys and move the site. A reader checks the whole chain, and asks "as it was when?", not "as it is now".
- **A browser key** (PROTOCOL.md 4.10; `public/static/browserkey.js`, `owner/keys.js`): the owner's passkey signs a
  delegation for a key made in this browser, which then signs records without a passkey prompt each time.
- **A record** (PROTOCOL.md 5; made by `public/static/records.js`, checked by `signed/recordcheck.js`): one thing
  someone did, signed by their browser key. The writer's own site stamps it as it passes it on.
- **A list** (PROTOCOL.md 6; `signed/lists.js`, `signed/listhost.js`): every item's records, numbered by the item's
  host, with a running head the host signs. The host checks each record before taking it; a reader checks the list
  entry by entry, so a host can't change or drop what's on it unseen.
- **An item** (PROTOCOL.md 7; `posts/items.js`, `posts/itemkinds.js`): a post, photo, poll or event: its first record
  starts its list.
- **A signed call** (PROTOCOL.md 2.3; `signed/signedcalls.js`, `signed/calls.js`, `calltable.js`): every call between
  sites is signed with the caller's hosting key, so the answerer knows which site is asking.
- **A copy** (PROTOCOL.md 8.7 to 8.9, 10.14; `copies/copies.js`, `copies/readthread.js`, `copies/threads.js`): what this
  site keeps of a friend's or a group's items, checked as above, so pages show them without asking again.
- **A note** (PROTOCOL.md 9; `copies/notes.js`, `groups/groupnotesin.js`, `signed/listentry.js`, `base/outbox.js`): a
  site telling its friends or members that something changed, carrying it signed, with the host's receipt for where
  it's on its list, so they needn't ask.

## Friends and groups

A friend's site and a group's site are both places this site keeps copies from, reads conversations from, sends the
owner's records to, and takes notes from. Wherever the two do the same thing, it's written once, and told which it's
dealing with by a **Source** (`copies/sources.js`; the type is in `types/afterwrd.d.ts`). A Source is plain data, made
only by `friendSource`, `groupSource` and `sourceByHost`:

- `src.kind` is `"friend"` or `"group"`, so `npm run check` narrows `src.row` to a `connections` or a `groups` row;
- `src.column` (`connection_id` or `group_id`) is the column its copies, notices and receipts are kept under. It's one
  of two constants, never built from anything a caller passed, so it's safe in SQL;
- `src.key` (the allowance's), `src.tag` (notifications'), `src.page` (its posts' address) and `src.timeout` (a group
  answers for all its members, so it's given longer) are the rest of what differs mechanically;
- `holderOf(src)` is the `{ connection }` or `{ group }` that `keepNotice` and the buzz checks take.

Why: three security findings in a row (security review 2026-12, D1 to D3) were a fix made on one side and not the
other. Nothing fails when the two drift apart, so what's alike is shared, and what isn't is listed below.

**Written once:** keeping copies (`copies/copies.js`: `keepFrom`, `allowedFrom`/`countFrom`, `trimSource`,
`forgetCopy`, a pull's page `keepPage` and where it asks from next `nextSince`); showing them (`copies/shown.js`
`copiesShown`: the other site's data first, this site's own fields after); opening a post (`copies/readthread.js`
`readThread`: the copy, and what's kept of its conversation, are only ever read or written through `src.column`); mention receipts (`copies/receipts.js`); and notes in: the receipt
check (`signed/listentry.js` `entryOnList`), a post gone and an event changed or called off (`copies/notesin.js`), and
what the owner is told (`copies/notices.js`); sending the owner's records on (`copies/relay.js`: `signedToPass` is the
one check that a record is the owner's, for that host, before this site sends it; `passOn` sends and keeps it;
`relayRecord` is a comment, vote or answer on either side's post; likes and a group's members list use the first two).

**Still written twice, so a change to one needs a look at the other:** the pull's loop around each page, and what it
does when the other site doesn't answer (`friends/friendpull.js` `pullFrom` and `noteFailure`, `groups/groupcopies.js`
`pullFromGroup`); and how a post's page finds its copy and asks for it again (`pages/posts.js` `friendItemPost`,
`pages/groups.js` `groupItem`; what they show of it is `pages/thread.js`'s, given the source).

**The host side**, answering other sites, is two route tables (`friends/friendhost.js` `FRIEND_ROUTES`,
`groupsite/groupposts.js` `GROUP_ROUTES`) over named route functions, each given a `caller` (`signed/hostroutes.js`
`Caller`: who's asking, and what they may read) once that side's own check of who's calling has passed. What's alike is
written once: a post's list as it's sent (`listAnswer`), what became of a caller's records (`checkRecords`), where their
next ask starts (`signed/listhost.js` `pageEnd`), and a note's entry with its receipt (`signed/listentry.js` `entryNote`).
The routes that differ (a friend sees only what's for them; a group's member sees everything, while the group is open)
stay in each table.

**What stays different, and why:**

- **Who may call.** A friend is someone the owner approved and hasn't blocked, and sees only what's for them
  (`signed/caller.js` `friendCalling`, `friends/friendhost.js` `mayCallerSee`). A group's member is on its signed members
  list (`groupsite/groupmembers.js` `signedMember`). The two answer different questions, so they stay apart.
- **Who's in charge.** A friend's posts are theirs alone: only they change their events. A group has an owner, and
  admins named in the owner's signed `role` records (`groupsite/memberrules.js` `checkRoles`), who may remove comments
  and call off other people's events. Only the owner closes a group.
- **Who a note may teach this site.** From a friend, only the writer of what the note is about (security review
  2026-11 H1, M5); from a group, those who signed something in it, its roles included. Each is that side's `learn`,
  passed to `entryOnList`, and runs only once the host's receipt has checked.
- **Posting.** The owner's post in a group goes to the group's site, which hosts it; a friend's posts stay on their own
  site, and friends' sites fetch them or are sent a note.
- **What only one side has.** A friend can turn the owner down, go missing or move (`said_no`, `missing_since`,
  `unmoved_since` on `connections`), and has an avatar, a birthday post, and posts for some friends only or written to
  one person. A group has pinned posts, albums, @here, repeating events, closing, reports to its admins, and
  `/_p/people` (identities its members' sites are missing).
- **Words.** A friend's event is one the owner is "invited to"; a group's, one they're "going to"
  (`copies/notesin.js` `HIDDEN`).

## Things that need care

These hold everywhere. A change that moves one of them says so, and says how it still holds.

- **Every redirect goes through `safeNext` or `backTo`** (`owner/redirects.js`), so nothing can send the owner off the site.
- **One `Origin` check**, in `app.js`: a POST, PUT or DELETE from anywhere else is refused before any handler runs.
- **Other sites' data goes first, this site's own fields after** (`{ ...theirs, id }`), so nothing a friend's or a
  group's site sends can overwrite what this site decides.
- **A limit is checked in the same statement that makes the change** (`base/counted.js`, rule "Limits" below), so
  calls that arrive together can't all get past it.
- **No keys in page data or downloads**: `pageData` (`base/util.js`) and `withoutKeys` take them out of what pages get,
  and `move/export.js` lists every column a download carries (`test/exports.mjs` fails on one that looks secret).
- **Everything a page shows is escaped** by the `html` template; `raw()` is only for HTML made here, and
  `scripts/unescaped.mjs` fails `npm run check` on a new use.
- **A change to a call, a record's shape or a signed field is a protocol change.** Other sites run other versions:
  update PROTOCOL.md in the same commit, and say what an older site does with it.
- **Migrations may change anything** (`base/migrate.js`): a newer database makes an older version stop and say so,
  and an update that has changed the database isn't undone.
- **Code that waits for something to happen** carries a `TRANSITION(<what>)` comment, so it can be found and removed.

## 1. Loaders: data, never HTML

The `ROUTES` table in `routes.js` lists every page. The loaders themselves are beside it, one file per area, as
`views/` draws them: `facebook.js`, `posts.js`, `home.js`, `friends.js`, `groups.js`, `notifications.js`, with what they
share in `data.js`.

```js
[pattern, section, loader, view]
[/^\/timeline$/, "timeline", timeline, views.timelinePage],
[/^\/posts\/([A-Za-z0-9_-]{43})$/, null, itemPost, views.itemPage],
```

- **pattern**: the address. Its captured groups are passed to the loader.
- **section**: the archive section(s) the owner must have published for this page to exist (`null`: always there).
- **loader** `(ctx, params, ...match)`: reads the database and other sites, and returns one of:
  - plain data (objects, arrays, strings, numbers, booleans, null), or
  - a `Response` (a redirect, an `.ics` file), or
  - `null`, for "not found".
- **view**: draws the data. `null` when the loader always answers with a `Response`.

Every loader's data passes through `pageData()` in [`src/base/util.js`](../worker/src/base/util.js). When tests run
(`CHECK_PAGE_DATA`, which `test/e2e/run.sh` sets on every site), it **refuses anything that isn't plain data, and any
secret column** (`their_key`, `key_hash`, tokens and so on: `SECRET_FIELDS`). This keeps two promises:

- A page's data could be sent as JSON as it stands, without leaking anything.
- A view has nothing it could use to read or change anything.

Rows that carry keys (friends, groups) go through `withoutKeys()` before they reach page data. When a page mixes in
data from another site, spread that data **first** and our own fields after, so a hostile site can't overwrite them.

A loader reads; it doesn't change the owner's own data, with **four allowed kinds of write**. Each is safe on a GET
because it is bookkeeping on the owner's own data, bounded, safe to repeat, and nothing a link from another site can
make bigger:

1. **A "seen" marker:** opening Notifications marks them seen (`activity`, which says so in its data: `markedSeen`).
2. **Bookkeeping from what was just read:** how a friend's site just answered (`noteAnswer`), their picture
   (`rememberPicture`), a poll or a repeating event's tally, `forgetGoneWords` blanking the words of something gone.
3. **Keeping what another site just sent:** opening a friend's post keeps its fresh copy and recounts a poll from its
   checked list (`friendItemPost` in `posts.js`), as the pulls that run behind every page do.
4. **A job the owner didn't ask for, started by the page:** Home makes the owner's birthday post on the day
   (`birthdayPostDue`, which signs with the hosting key), and starts the checks and pulls that run behind it.

Anything else that changes data is an action, behind a POST. **`OWN_PAGES` in `src/views/nav.js`** is the list of pages
the browser fetches ahead when a pointer rests on a link: it may hold only loaders that do none of the four, because a
prefetch is a GET and a hover must never write. Adding a write to a loader on that list means taking it off the list.

If a friend's or group's site can't be reached, the loader throws a `Problem(view, data)`. The page then shows that
view instead (`friendProblem` or `groupProblem`).

**`ctx` vs `frame`:** loaders get `ctx` (the `Ctx` type in `routes.js`): `env`, `db`, `url`, `user`, `work`, `zone`,
`connected`, `fromElsewhere`, and `chosen`, a promise of what's published from Facebook (`await ctx.chosen`). That's
all: some loaders start before the header's lookups are done, so nothing the header shows is in `ctx`. Views get the
`frame`, which is only what the header and links need (who's signed in, their picture, the menu counts, the time
zone, `chosen` as a list), with no database and no secrets. A loader tells the router something only through its data
(`activity`'s `markedSeen` clears the menu's count), never by changing `ctx`.

A page with many parts gathers them by name, not by position: `together({ a: …, b: … })` in `pages/data.js` waits
for them all at once and gives back an object, so one added in the middle can't put the rest out of step (Home's
`home` is the example: its stream, notices, friends, On this day and composer).

## 2. Views: they only draw

Views live in [`src/views/`](../worker/src/views/), one file per area:

| File | Draws |
| --- | --- |
| `facebook.js` | the Facebook download, Posts |
| `notifications.js` | Notifications: every notice is one `notice()` around its sentence |
| `home.js` | Home, Memories, Add to home screen, Help (its words are in `help.js`, shared with afterwrd.app) |
| `items.js` | afterwrd 2's signed posts and their comments, with the `data-sign` forms the browser signs |
| `friends.js` | friends and their pages |
| `connections.js` | adding and introducing friends |
| `groups.js` | groups, members, a group's problem page |
| `events.js` | events, calendars, edit pages |
| `photos.js` | adding photos, choosing a profile picture or cover |
| `reports.js` | telling someone about something, and Things to look at |
| `devices.js`, `import.js`, `export.js`, `update.js`, `checks.js` | the owner's tools: Your devices, Import, Download everything, Update, and what a friend's check found |
| `pages.js` | the pages for people who aren't signed in (sign-in, device links, messages) |
| `layout.js` | the page frame (`page`, and `pageDocument`, the whole document it goes in) |
| `nav.js` | the header and menus |
| `assets.js`, `icons.js` | a script's or stylesheet's fingerprinted address, integrity value and the import map; the icons |
| `parts.js` | pieces used everywhere: cards, threads, menus, polls, faces, the friend picker, the pager, the photo viewer (`viewer`), the composer (`composer(kind, …)`) |
| `sign.js` | the `data-sign-*` attributes of a form the browser signs (`signAttrs`, `signPlain`): the only place they are spelled out |
| `grouphead.js` | the head and tabs every page of a group has |
| `html.js` | the `html` template tag, `attrs`, `scriptJson`, and `dataScript` (data in the page for the browser's scripts) |
| `format.js` | dates, summaries, picture addresses, `count(n, "photo")` |

**A piece used by more than one area lives in `parts.js`** (or `nav.js`, for the tab marks), not in whichever area wrote it first:
a face, a pager, the friend picker. A form that is signed takes its `data-sign-*` from `sign.js`, never by hand: the
attribute names are the contract with `ui/sign.js`. A photo's page is `viewer(…)`; its keys and swipe are `ui/viewer.js`,
not a script in the page.

A view is a function `(frame, data) → html`. **It does no I/O.** It doesn't read the database, call another site,
or change anything. Views may import each other freely (the imports are
used only when a page is drawn, so the cycles are harmless).

**Outside `views/` a view may import only a leaf:** a constant from `limits.js` (a length a page and its action both
need), a row's state from `predicates.js` (`gone`, `closedGroup`), `util.js`, `calendar.js`. Not an action's file
(`groups.js`, `reports.js`, `friendcopies.js`: each pulls in most of the program). What the page needs that a leaf doesn't
hold, the loader works out and hands over as data: whether a group post can still be edited, its album, whether it is
pinned (`groupcopies.js`); the group's owner among its members (`parseGroup`'s `ownerPerson`); why a group can't be read
(`kind`, from the status its site answered, never from its words); a calendar's items and the posts under its grid.

Write HTML with the `html` tagged template ([`views/html.js`](../worker/src/views/html.js)). It escapes **every**
value you put into it, unless that value is already HTML (another `html` result, or `raw()`). Arrays are joined, and
`null`, `undefined` and `false` draw as nothing. Use `raw()` only for text you made yourself, never for anything a
person or another site wrote.

## 3. Actions: plain in, plain out, `Refusal` for no

An action is the code that changes something: posting, commenting, approving a friend, answering a poll. It's a
function (exported only when another file calls it) that:

- takes plain values (`env`, the site's origin, the user, and the fields it needs),
- returns a plain result (or nothing),
- throws a **`Refusal(message, status, more)`** when it won't or can't do it ("Comments can be up to 2000
  characters.", 400). The message is written for the person and shown to them as it is.
- knows nothing about forms, redirects, pages or JSON.

A thin **web wrapper** in each area reads the form or the JSON, calls the action, and turns the outcome into a
response: usually a 303 redirect back (the form's `back` field, read only by `backTo` or `backPath` in `redirects.js`, which call `safeNext`), a message page, or `{error}` as JSON. Anything
thrown that isn't a `Refusal` is a fault, and stays one.

```js
// items.js: the wrapper for a new post
try {
  const made = await createItem(env, host, body.sent, photos, { guests: body.guests, salt: body.salt });
  return json(made);
} catch (error) {
  if (error instanceof Refusal) return json({ error: error.message }, error.status);
  throw error;
}
```

Examples: `createItem` (`items.js`), `choosePicture` / `editAlbum` / `deleteAlbum` (`photos.js`), `makeFriendLink` /
`decideRequest` / `removeFriend` (`connect.js`), and the actions in `membership.js`, `events.js`, `checks.js` and
`devices.js`.

What people write (posts, comments, edits, deletes, votes, answers, likes) is a record signed in their own browser
(`public/static/ui/sign.js`, from a form's `data-sign` attributes) and sent as the form's `sent` field.

**There are three ways of saying no, each for its own place:**

| Way | Where | Why |
|---|---|---|
| `throw new Refusal(message, status)` | Actions the owner (or their browser) asks for: `createItem`, `makeList`, `decideRequest`… | The wrapper turns it into a page, a redirect or `{error}`; anything else thrown is a fault. |
| return `{refused}` | Taking a record onto a list (`recordOn` in `items.js`, `takeGroupPost`, with the lists' rules in `lists.js`) | A record that doesn't fit isn't an error: the caller decides whether to keep it to send again, say why, or pass the words on. Callers always look at it. |
| return `{error, status}` | Handlers of calls from **other sites** (`takeLike` in `likes.js`, `takeReport` in `reports.js`, `newPost` and `takeJoin` in the group's site, the `/_p/` handlers) | Another site's call is answered as JSON with the status it should see (PROTOCOL.md 2.5): `answered(result)` in `util.js` turns `{error, status}` into the reply (the status leaves the body) and anything else into a 200. A returned value can't be mistaken for a fault of this site's own, and the handler can't forget to catch it. |

New code picks by who's asking: the owner, a `Refusal`; a list, `{refused}`; another site, `{error, status}`.

A check that only says what's wrong with something (`pollTrouble`, `eventTrouble`, `postTrouble`) is a pure function that
returns the words, or `null`, and is named `…Trouble`: the action throws it as a `Refusal`, a list returns it as `{refused}`.

A catch that turns what was thrown into words for the person answers only for `isSaid(error)` in `util.js`: a `Refusal`, or
what another site answered or didn't (`callError` in `sites.js`). Anything else is a fault: it is rethrown, so it is logged
(`errors.js`) and answered as one (500), not shown as a 400 with its message.

Because actions don't know how they were called, anything else can call them: a JSON API, a test, a server command.
That's why the split is there.

## 4. The browser: extras, and what writing needs

**Reading, and the settings-type forms, work with scripts turned off:** pages draw on the server, forms post, the site
redirects. The scripts in [`public/static/ui/`](../worker/public/static/ui/) make that smoother, and are never
required for it. They are driven by `data-` attributes the views put on elements (about forty-five of them: grep
`data-` in `ui/` for the list, and `main.js`'s header for the parts).

**Writing what people say needs the browser's script.** A post, comment, edit, delete, vote, answer, like, group join or
diary entry is a record signed in the owner's own browser (`ui/sign.js`, `ui/groupsign.js`, `letsign.js`, `compose.js`,
`diary.js`, from a form's `data-sign` attributes), then sent as the form's `sent` field. The server refuses an unsigned
one ("This browser can't sign for you yet"). So those need script, WebCrypto and IndexedDB, and have no no-script
fall-back; don't look for one.

Whether this browser may sign now (it has a key, the site allowed it, its 30 days haven't run out) is asked in one
place, `signingKey()` in `browserkey.js`; a caller that must sign throws `CANT_SIGN` (beside it) on `null`. Don't test
the key's `person` and `expires` again.

A script that asks the site for something uses `post.js` (`postJson`, or `answered` round any other `fetch`): the site's
own words if it refused, and one message (`OFFLINE`) if it couldn't be reached.

The extras:

- **`main.js`** imports each part in order (its header lists them). `nav.js` loads it as a module and preloads each
  part, worked out from the files in `ui/` (`assets.js` `UI_PRELOAD`: every one but `main.js`), so a new
  part needs no list to keep.
- **Forms sent in place** ([`inplace.js`](../worker/public/static/ui/inplace.js)): a `form[data-inplace]` is sent with
  `fetch`. On success, the nearest `[data-region]` (found by its `id`) is replaced with a fresh copy, drawn by the
  site exactly as it would draw the whole page. `data-inplace="remove"` removes the region instead (a deleted post,
  a notice put away). `data-stay` marks a form that leads back to the page it is on, which then replaces itself in the
  history. When it's done, the script fires an `afterwrd-inplace` event, which tests wait for.
  - The form sends an `Afterwrd-Redraw` header naming the page to redraw from. When the action succeeds (a redirect),
    `redrawn()` (`src/redrawn.js`, from `app.js`) sends that page back in the same answer, so a slow phone makes one trip, not two.
  - A refusal's words are read from the site's own message page, so they're written once, in the action.
- **Settings-type forms stay plain** on purpose: a full reload is fine for them.
- **Globals** for inline page scripts: `window.askFirst` (the "are you sure" box) and `window.afterwrdSent` (clears a
  saved draft); `window.afterwrdSigning` is the Your devices page's; `window.afterwrdLive` is for the tests only.

The service worker handles only GET page loads, and only answers with the browser's own preloaded response or the
offline page. It never makes requests itself, so it can't get round the `Origin` check.

**Three kinds of file sit in `public/static/`, with a rule each:**

| Kind | Which | Rule |
|---|---|---|
| **Public**, served before anyone signs in | `signed.js`, `browserkey.js` (`PUBLIC_SIGNING` in `src/base/static.js`), the fonts and the home-screen app | Code only, the same for every site. May import only other public files, and holds nothing site-specific: an import of anything else would serve that file to everyone and break the sign-in page only in a signed-out browser. |
| **Shared with the Worker** | `signed.js`, `records.js`, `labels.js`, `activity.js`, `repeatwords.js` (imported by `src/`), `onward.js` (the tabs a tab-switch cookie may go on to: `tabswitch.js`, `nav.js` and `ui/tabs.js` all read it) | Touch no `window`, `document`, `localStorage`, `IndexedDB` or `fetch`, or the Worker fails to load. |
| **Browser only**, behind sign-in | everything else | Free to use the page. |

## Adding a page

1. Write a loader in the area's file beside `routes.js` (`home.js`, `friends.js`…), and add it to `ROUTES`. Return plain data via the table, or `null`.
2. Write a view in the right `views/` file. Draw only from `frame` and `data`.
3. Add `[pattern, section, loader, view]` to `ROUTES`.
4. Run `npm run test:e2e` for the area. `CHECK_PAGE_DATA` will catch a key or a non-plain value in the data.

## Adding an action

1. Write a function that takes plain values and throws `Refusal` for anything the person should be told (exported
   only if another file calls it).
   Do limits and checks inside it. Where two requests at once could both get past a limit, check it in the same
   database statement that does the change.
2. Call it from the area's web wrapper: read the form, call it, redirect back with `backTo(form, url, fallback)`, and turn a `Refusal`
   into the message.
3. If it's something you do while reading, add `data-inplace` to the form and make sure the part of the page it
   changes has a `data-region` with an `id`.
4. Don't add an `Origin` check of your own: `app.js` already does it for every signed-in POST.

## Where the rules don't apply

These parts are step-by-step flows or protocols, not pages and actions, and are left as they are on purpose:

- `auth.js` (passkeys, sessions, device links) and `recover.js` (getting back in through Cloudflare)
- `update.js`, `auto.js`, `connectflow.js`, `groupsites.js`, `deploy.js`: the step-by-step JSON flows for updating
  and making sites and groups. `groupsites.js`, `move.js`, `movein.js` and `importer.js` throw `Refusal` for what the owner
  should be told; `update.js` and `cloudflare.js` still throw plain `Error`s with words for the owner, so the flows that
  call them (`groupsites.js`'s handler, `update.js`) still show every message (to do: they become `Refusal`s, and the
  catch-all goes). `cloudflare.js` is also used by the installer in `central/`, which is deployed
  separately.
- `importer.js` and the Facebook import (most of the work happens in the browser)
- The installer, `central/` (install.afterwrd.app and afterwrd.app's pages), a Worker of its own, deployed by hand:
  `index.js` its routes, `steps.js` the install and repair steps, `pages.js` its two pages (`install.html`,
  `repair.html`, filled in when served; their scripts are written as they run in the browser), `site.js`
  afterwrd.app's pages from `installer/`. It imports from `src/` (`cloudflare.js`, `deploy.js`, `releases.js`,
  `util.js`, `version.js`), so a change there may mean redeploying it.
- The handlers between sites: `/.well-known/afterwrd`, `/_p/`, `/_group/`, `/_member/`. Their rules are in
  [`PROTOCOL.md`](../PROTOCOL.md), which other sites rely on, so it changes with care.

## Small helpers

Look in [`src/base/util.js`](../worker/src/base/util.js) before writing one; it imports nothing, so any file may use it.
It holds: the answers (`json`, `htmlResponse`: a page as the reply, not the escaping `html` tag of `views/html.js`), page data and `Refusal`, time (`now()`, `HOUR`, `DAY`; a limit a test shrinks
goes through `limits.js` `rateWindow` and `dayOf` instead), text (`escape`, `cleanText`), hashing and encoding
(`sha256` for bytes, `sha256Hex` for text or bytes as hex, `randomToken`, `randomHex`, `toBase64` and `toBase64Url` with
their readers, `sameSecret`: the compare that doesn't tell how much matched), ids and cookies (`readCookie`,
`withCookie`). An id (a person, a post, a fingerprint, a public key) is 43 characters of base64url, and anything that
arrives from someone else and should be one is tested with `isId(value)` (or `idOrNull(value)`: the id, else null),
never with a pattern written out again; a longer pattern with an id in it is built from `ID_PATTERN`. (The browser's
`public/static/records.js` and `signed.js` have their own, as the browser can't import `util.js`: `signed.js` `hex` is
`toHex`'s twin.)
Which version is newer, and what a version looks like, is [`src/base/version.js`](../worker/src/base/version.js) (also imported by
`central/` and `scripts/release.mjs`). The check of the site's own key is `objects.js` `checkKey`. Files in
`selfhost/` are copied, not bundled, so they can't import any of this: what the server's commands do is done by the site
(`owner/servertools.js`).

A call to another site (`callFriend`, signed, in `calls.js`; `callSite`, unsigned, in `sites.js`) has its answer read in
one place, `fetchAnswer` in `sites.js`, which throws an error with the `status` the site answered (0: no answer). What an
error means is asked of `calls.js`, never worked out again from the status or the words: `isDuplicate` (409 "duplicate":
already taken, which counts as sent), `isBehind` (the site is on an older afterwrd and hasn't got the route), and
`busyUntil` / `busyText` (it has had a lot from this site today). Any other refusal is shown in its own words.

**Reading what another site sent has one reader each.** The record inside a signed thing (`{record, sig, …}`, from a
friend's or group's site, or stored in an entry) is read with `recordOf(sent)` in `public/static/records.js`: it parses
and checks, and gives `null` for anything that isn't one (nothing, a number, text that isn't base64), so no caller
guards it again; `entryRecords(entries)` in `listhost.js` is the records of a list's entries. A request's JSON body is
`readJson(request)` in `util.js` (an object, else `{}`), and a call's body bytes are `bodyJson(bytes)` in `caller.js`.
Don't write `parseRecord(fromB64url(…))`, or `request.json().catch(…)`, out again.

**Which rules judge a list is chosen once** (`makeRules` in `memberrules.js`). A list whose id is the host's own is a group's
members list (`MemberRules`), a post in a group goes by `GroupRules`, anything else by `Rules`. The host taking a record
(`listhost.js`), a site reading a friend's or group's list back, and a site moving in all ask `makeRules` and hand the rules
to `checkList`, so a host can't take what a reader would refuse. A third kind of list is one more line there, and the
rules say whether they want each entry's words (`readsContent`) rather than the host asking for them by name.

**A list of people set aside by key is one shape** (`peoplelists.js`): `personList("blocks")` and `personList("mutes")` give
`has`, `among`, `all` and the add/remove form (POST only); `blocks.js` and `mutes.js` add only what is different (blocking
ends a friendship first). A third list is a third `personList`, not a third copy.

**Failing quietly has a rule** ([`src/base/errors.js`](../worker/src/base/errors.js)). Dropping an error with `catch {}` is fine for
reading something that may not be there (a JSON parse, storage, a URL) and for a call to another site that may be down
(the friend who "hasn't answered" is recorded by whoever asked). Work that is best-effort but is *this site's own* code
(a pull's bookkeeping, a comparison, a job after the answer has gone) goes through `attempt(env, "what", job)` (waits,
gives a fallback) or `background(env, work, "what", job)` (after the answer): a fault is logged and kept for Help, and an
error with a `status` (another site's answer, or a refusal) is not. The label holds nothing of anyone's. Everything
else that is logged goes through `logError("Context", error)`: its words only, never the error whole (`app.js`'s
unexpected-500 path is the one exception: the stack is the log's only copy of where it came from).

## The database

- SQLite, in the site's own object (`src/base/sqlite.js` gives it D1's interface, so the code reads `env.DB` as before).
- Reaching the site's objects (`site`, `outbox`, `vault`, the media shards) and the one check of the site's own key: `src/base/objects.js`. It imports nothing, so feature files use it without importing the classes' files.
- The owner: `src/owner/owner.js` holds the readers of `own_identity` and the owner's name (`ownIdentity`, `ownPerson`, `ownHost`, `ownOrigin`, `ownMove`, `hasIdentity`, `ownerName`, `profileToSign`). Writes to the row stay in `keys.js`. Read only the column you need.
- The `settings` table: every key is named in `src/base/settings.js`, and a plain read, write or removal goes through its helpers (`getSetting`, `setSetting`, `setSettingIfNone`, `removeSetting`). A write that claims, merges JSON or compares first stays written where it is used.
  Migrations live in `worker/migrations/NNNN_name.sql` and are registered in `src/base/migrate.js`. A new site starts from
  `0000_baseline.sql` (the 87 migrations before 3.0.0, folded; `migrate.js` keeps their names, so a site that ran them
  isn't taken for a newer version's, and one with only some of them is refused as too old). Each file is split into
  statements at `;` (`src/base/statements.js`), except inside a trigger's `BEGIN … END`: don't put semicolons inside strings
  or comments that matter. Triggers keep a count or a "changed" marker in step with their table, and
  `test/triggers.mjs` checks what they leave.
- **SQL is written where it's used**, in the loader or action that needs it, never in a view. There is no general data
  layer, on purpose: a query beside the code that wants it is the easiest thing to read. When the same statement, or
  the same settings key, turns up in a third place, give it a name in the module that owns the table: the owner's row
  is `ownIdentity` in `owner.js`; settings are in `settings.js`; and "a friend", "a request waiting", "in the group" and
  "a group I've joined" are the fragments in `predicates.js` (`friendSql("c")`, `memberSql()`, `groupJoinedSql()`, …:
  pieces of a WHERE or an ON, taking the table's alias). A query for any of those uses the fragment, so a new state
  (a friend who is paused) is added in one place. The group's own people (its owner's row, who is in among some person
  ids) are read through `groupOwner`, `membersAmong` and the like in `groupmembers.js`. Where two requests at once
  could both pass a limit, put the limit in the same statement as the change.
- **A friend going is forgotten in one place**: `forgetFriend` in `src/friends/forgetting.js` (the owner removing, declining
  or blocking them, and their removing this site, all call it). A new table with a `connection_id` column goes on its
  `FORGOTTEN` list, or on `KEPT` with the reason; `test/forgetting.mjs` fails for one that is on neither.
- Migrations may change or drop things when the design calls for it. The code copes with a database newer than
  itself (a holding page), and there's no rollback after a breaking migration.
- `npm run check` generates row types from the migrations (`types/rows.d.ts`), so code can say
  `@type {Row<"connections">}`.
- Every release must update existing sites. Test that with `npm run test:e2e -- upgrade <older tag>`.

### The main tables

What's written on afterwrd is signed records, kept in signed lists ([PROTOCOL.md](../PROTOCOL.md) says exactly how);
your Facebook download stays as it came, in tables of its own, and an import replaces only those.

| Table                    | What                                                                          |
|--------------------------|-------------------------------------------------------------------------------|
| `own_identity`, `delegations` | Your identity (your passkeys', recovery code's and site's keys), and the browsers that may sign for you |
| `identities`             | Other people's identities, as checked                                         |
| `items`, `item_photos`   | Posts, photos, polls and events: yours, or on a group's site, the group's     |
| `lists`, `list_pages`, `checkpoints` | Each item's records (comments, edits, deletes, votes, answers) in the order its site took them, with that site's signed running fingerprint |
| `copies`                 | Friends' and groups' items and conversations, kept as your site checked them  |
| `sent`                   | What you've signed and sent elsewhere, with the receipt that it was taken     |
| `connections`            | Your friends, by identity                                                     |
| `groups`, `group_members`| Groups you're in or run; on a group's site, its members                       |
| `notices`, `blocks`, `mutes` | Notifications, and people you've blocked or muted                         |
| `reports`, `reports_sent`| What's been raised with you (or a group's admins), and what you've raised     |
| `media`, `albums`        | Photos and videos (by fingerprint), and your albums                           |
| `posts`                  | Your Facebook posts (`source` says where each came from)                      |
| `facebook_people`        | Everyone named in the download; `friend_since` set for current friends        |
| `facebook_post_tags`     | People tagged in your Facebook posts                                          |
| `facebook_comments`      | Your comments and replies on Facebook, with whose thing they were on          |
| `facebook_reactions`     | Your likes and reactions on Facebook                                          |
| `facebook_tagged_photos` | Other people's photos you're tagged in (links only, no images)                |

The rest are in [worker/migrations/0000_baseline.sql](../worker/migrations/0000_baseline.sql), and any migrations after it.

## Limits

`src/base/limits.js` holds a number only when more than one file, a test, or another site's behaviour depends on it. A cap
used in one place stays beside the code it caps, as a named constant with a comment saying what it protects. If a
number is copied between a view and the code that enforces it, declare it once in the file that enforces it and
import it (the browser scripts keep their own copy, with a comment naming the server's).

**A limit is checked in the same statement that does the change**, never read and then written (two calls at once can
both pass a count that was read first). For the log tables (`ask_log`, `introduce_log`, `passed_on`, `check_tokens`,
`here_log`: one row per thing a sender did, one sender's limit and everyone's) that statement is `takeLog` in
`src/base/counted.js`; a new one is added to its list of tables, and `test/counted.mjs` is its test. Limits of another shape (a
table's size, a count of things in a state, `likes_taken`'s per-person day) are written by hand as one `INSERT … SELECT …
WHERE (count) < limit`, with a comment saying which limit is in which clause. One exception is written where it is: a
group's new post reads its member's counts first and writes after (`checkRoom` in `groupposts.js`), which holds only while
nothing between the two waits for another site.

## Comments

- A comment says **why the code is as it is now**. No version numbers, "used to", "before X", "since", review ids or plan
  steps (`step 6c`): history is the commit message's job.
- A guard that exists because of a security finding says in a sentence what it stops. It may then name the finding in
  one format, `(security review 2026-12 D3)`; the sentence is the part that matters, as the reviews are not in the
  repository.
- Code that exists only until something happens carries one greppable tag, `// TRANSITION(<what it waits for>): <why>`,
  for example `TRANSITION(every site on 2.11.0)`. It is the only place a version or a date may appear in a comment, so
  removing it later is a grep.
- A comment points only at a document that is in the repository (this one, `PROTOCOL.md`, or a plan doc listed under
  *Design history*), by section and never by plan step.
- Every file's first lines say what it is for, in the present tense.
- This is applied to an area when you're in it, not in one sweep.

## Design history

`PROTOCOL.md` is the specification other sites rely on. These notes record why the design is as it is; they are
records, not specifications, and where they differ from `PROTOCOL.md` or the code, those win:
[`signed-conversations.md`](signed-conversations.md), [`safety-plan.md`](safety-plan.md),
[`site-object-plan.md`](site-object-plan.md), [`security-and-install-plan.md`](security-and-install-plan.md).

## Checks

- `npm run check`: type checks (JSDoc) for the server, the installer, the browser scripts and the service worker, and that "Where things are" above lists every file in `src/` (`scripts/where.mjs`).
  This also runs in CI on every push.
- `npm run test:e2e`: the end-to-end tests, with several sites talking to each other. Run them before every release.
