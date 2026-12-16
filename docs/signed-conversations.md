# Signed items: a clean design for afterwrd 2 (20 Nov 2026)

> *A record of why the design is as it is, not a specification. `PROTOCOL.md` is the specification; where this differs from it or from the code, those win.*

Worked out in conversation on 20 Nov 2026, during the messaging review (docs/messaging-review.md). **Nothing here is
built.** It's a design from scratch: it doesn't try to fit today's tables or protocol. How to move people's data
across comes later (section 12).

- **Reviewed 20 Nov,** by an independent review (given the code and this document, not the conversation) and a
  threat model (docs/threat-model.md).
- **This version includes the review's fixes and the threat model's "do now" items.** Ste's decisions are in the table
  at the end.

Ste's brief:
- Make everything people do to each other's things tamper-proof. Design it in from the start, not as a fix later. A
  big rewrite and a protocol break are fine.
- **Pages look as they do now,** plus comments behind a button: "Comments" when a post has some, "Comment" when it
  has none (messaging review, item 0).
- **Up to 1,000 friends, and groups of up to 1,000 members,** on Cloudflare's free plan. Groups are capped at 40
  today (`MAX_MEMBERS` in groups.js), so this is a big step.
- **Polls are public,** and so are event answers to everyone invited.

docs/how-sites-talk.md describes how things work today.

## The problem

afterwrd is self-hosted, so whoever runs a site has full control of its database. Today the host can change, drop or
invent other people's words, votes and answers. Ann can edit Bob's comment on her post, and everyone except Bob sees
the changed words. A group's creator can do the same to every member's posts, and invent members. And a bad release,
or someone who takes over a site's Cloudflare account, can act as its owner.

**The aim:** a host can still remove things openly, but can't change anyone else's words, forge them, or hide them
without leaving a trace that can be found. Nobody but the owner, on their own devices, can act as the owner.

## The design in brief

1. **People sign with their passkeys.** Signing in creates a key in the browser that can't be copied out, and the
   passkey signs it for 30 days: one fingerprint or Face ID, as today. The site holds only a **hosting key**, which
   can sign the order of things on its items and its calls to other sites, but never anything as the owner. A
   **recovery code**, kept off the site, can replace lost passkeys.
2. **Everything has a home.** A post, photo, poll or event lives on its owner's site, or on its group's site. That
   site is the item's **host**.
3. **Everything anyone does to an item is a signed record in the item's list:** comments, edits, deletes, votes,
   answers, the owner's own changes, and removals. The host numbers the list, keeps a running fingerprint of it, and
   signs that.
4. **Each record vouches for what its writer had seen,** and for the writer's own previous record on that item. Once
   anyone has acted after a record, it can't be dropped without a marker, and nobody can reorder one person's records.
5. **Removals are signed markers.** Everything but a fingerprint is thrown away, and the list still checks.
6. **Receipts.** When the host takes a record, it signs "taken, as number 6" and sends that back.
7. **Everyone keeps a signed log of what they've sent,** with the receipts. Their site checks it against the hosts and
   tells them if anything goes missing or changes. It's never used for display.
8. **Readers check once, on arrival,** and remember the newest point they've checked in each list.
9. **Reading never waits on anyone but the host.** Home is built from local copies. A thread opens with one call to
   its host.

## Where the ideas come from

- **Signal** avoids signatures on purpose, so a leaked chat proves nothing. That works because nobody in a Signal chat
  relies on anyone else's copy. On afterwrd, Ann's friends rely on Ann's copy of Bob's words, and checking it without
  trusting Ann needs exactly the proof Signal avoids (decision 1).
- **Facebook** asks you to trust the company. Messenger's *message franking*, where abuse reports can be checked only
  by the moderator, is worth remembering if private messages come back.
- **Bluesky (AT Protocol)** is the closest model: signed records, an identity that is a key, replies pinned to the
  fingerprint of what they reply to, and hiding recorded as the host's own action. Bluesky's content is public, though;
  afterwrd is friends-only.
- **Matrix** links each event to the ones before it, which is where "vouches for what it had seen" comes from. We take
  only that, not Matrix's copying of every room to every server.
- **git** works the same way: each commit covers everything before it.
- **Passkeys (WebAuthn)** are already how owners sign in. A passkey can sign any fingerprint, not just a sign-in.

---

## 1. Identity and keys

### Three kinds of key

| Key | Where it lives | What it signs | If it's stolen |
| --- | --- | --- | --- |
| **Passkeys** | the owner's devices, or iCloud or Google Password Manager; can't be copied out | 30-day browser keys; changes to the identity | the thief can act as the owner until a passkey is removed (7 days, cancellable with the recovery code) |
| **Browser key** | one per browser, created at sign-in, can't be copied out (WebCrypto, kept in IndexedDB) | the owner's records: posts, comments, votes, answers, friend asks | only usable by code running on that browser |
| **Hosting key** | the site's storage | list heads, receipts, calls to other sites, and a group's own actions | the thief can misbehave as the host (refuse, show different versions), but can't sign as the owner |
| **Recovery key** | derived from a recovery code the owner keeps off the site (printed, or in a password manager) | adding a passkey when every device is lost; cancelling a pending change | the thief can start a takeover, which takes 7 days and is shown to the owner and friends |

A group has no owner devices. Its site holds the group's hosting key, and that key signs only the group's own actions.
Admins act with their own keys.

### Signing in

Signing in works as it does today, with one prompt:

1. The browser makes a new browser key.
2. One fingerprint or Face ID signs both the sign-in challenge and "this browser key may sign for Ann until <30 days
   later>". That is a **delegation**.
3. For 30 days the browser key signs in the background, shared by every tab, with no prompts.

If iPhone Safari wipes the browser's storage (after 7 days unused, unless the site is on the home screen), the next
post or comment brings one prompt for a new browser key.

The browser signs, then sends the record to its own site, which stores it in `sent` and passes it on. Browsers never
call other sites. Big jobs like a Facebook import are signed in the browser too: 10,000 records take well under a
second.

### The identity document

The identity document is signed by a passkey and lists:
- the passkeys' public keys;
- the recovery key's public key;
- the hosting key;
- the address;
- a sequence number;
- whether the identity is closed.

It's published at `GET /.well-known/afterwrd` with **no name or picture**. Nothing about a person is public, as today.

- **Profile.** The name and picture are in a separate signed **profile**, given only to signed callers who may see it,
  and passed along by hosts. The picture is carried as a small thumbnail, so nobody's browser loads a stranger's
  picture from the stranger's site.
- **Delegations** travel with records: hosts pass along the delegation behind each record, as they pass along
  identity documents.
- **Checking a chain.** A reader checks record → browser key → delegation → passkey → identity document. Each step is
  cached, once per browser key and once per person.

### Changing keys, recovery and moving

- **Adding a passkey** takes effect at once, with today's new-device notice.
- **Removing a passkey, changing the recovery key or changing address** takes effect after **7 days**. Meanwhile the
  owner sees it on Home and friends see "Ann's keys are changing". Any current passkey or the recovery code can
  cancel it.
- **Losing every device:** the recovery code adds a new passkey, which also waits 7 days.
- **Rotation chains are passed along with identity documents.** Readers keep the highest sequence number per person.
  If two different changes are signed with the same sequence number, the identity is frozen and friends are told.
- **The hosting key** can be replaced by a passkey at any time, at once. It has no power over the identity.
- **Moving a site** is a signed address change. Nothing secret is ever in a download.
- **Closing an identity** is a signed "closed" in the identity document. Honest sites then drop their copies.
- **A new identity at an old address** (someone lost everything, including the recovery code) arrives as an ordinary
  friend request, never as an automatic switch.

### Names and people

- **Friends keep the name you approved,** and renames are shown ("Bob, now 'Robert'").
- **Look-alike names** of friends and of fellow group members are flagged ("not your friend Bob").
- **People you don't know** are shown as "known through Ann" or "known through the group". Counts are split: "12
  votes, 4 from people you know".
- **A host can invent people** (keys with any name and picture), and nothing can fully stop it (section 10). These
  rules make it visible rather than convincing.

### Blocking

Blocking is quiet and by key. A blocked person's records aren't taken on your items, their notes and friend asks are
dropped, and you don't see their entries on others' posts or in groups. They aren't told. A block is a row in `ties`
and costs nothing else.

### Signed calls

Every call between sites is signed with the caller's hosting key, using RFC 9421 (HTTP Message Signatures, Ed25519).
- **The receiver checks the full address the signature covers against its own,** not the path or a Host header. This
  matters behind proxies and on custom domains. Otherwise a signed call to one site could be replayed against another.
- The time must be within 5 minutes.
- The key must belong to a friend, a member, or someone with a record in the list being asked about (section 7).
- There are no per-friend passwords, and ending a friendship is forgetting a key.
- **Everything signed starts with what kind it is** (`afterwrd record 2`, `afterwrd head 2`, `afterwrd delegation 2`
  and so on), as `src/update/releases.js` already does for releases. A signature for one kind can never pass as another.

## 2. Items, records and lists

### Records

A record is the exact bytes the writer's browser signed: JSON, stored and passed on as received, never rebuilt.

| Field | Meaning |
| --- | --- |
| `kind` | `item`, `change`, `comment`, `edit`, `delete`, `vote`, `answer`, `close`, `remove`, `join`, `approve`, `leave`, `role`, `calloff`, `tie`; `like` is reserved for later (section 14). A block is local only, never sent |
| `author` | the writer's person key (a passkey's identity), plus the browser key that signed it |
| `host`, `item` | where it lives: the host's key, and the item's id |
| `seen` | the list point (number and fingerprint) the writer last saw |
| `prev` | the fingerprint of the writer's own previous record on this item, or none |
| `about` | for `edit`, `delete`, `remove` and `calloff`: the record or date it acts on |
| `version` | for `vote` and `answer`: the fingerprint of the item's version being answered (its `item` or latest `change`) |
| `role_at` | for admin actions: the members-list point at which the admin held the role |
| `mentions` | keys it mentions |
| `audience` | for `item` and `change`: who it's for, as a kind (`friends`, `list`, `invited`, `group`), plus a salted fingerprint of the exact list of keys. Never the list itself |
| `body` | SHA-256 of a 16-byte random salt, then the content |

- **Content beside the signature.** The content (words, photo fingerprints, options, event details, the chosen
  answer) and its salt travel beside the signed bytes. The signature covers only the salted fingerprint.
- **A record's fingerprint is its id,** so a resend is harmless. An item's id is the fingerprint of its `item` record.
- **Times shown are the host's "taken at" time,** not the writer's `at`, which could be backdated.

### Lists

Every item has a list, and so does a group (its posts, and its members). Entry `n` holds a record's fingerprint and
the host's "taken at" time:

```
head(n) = SHA-256("afterwrd head 2" || host key || item id || head(n-1) || n || record fingerprint || taken at)
```

The hosting key signs `head(n)`, and that signature is the receipt.

- **Adding an entry happens in one uninterruptible step.** The record's signatures are checked first. Then the host
  reads the head, computes the new head with a synchronous SHA-256, and writes it, all in one `transactionSync`. Then
  it signs the head. Two comments can never both become number 6. A test posts many records at once.
- **Stored in pages.** Entries are stored 50 to a row (`list_pages`). Reading a 2,000-entry list is 40 rows, not
  2,000. Opening a big thread over and over can't use up an account's reads.
- **Two people acting at the same moment.** Bob's comment becomes 6 and Dave's 7, which says it had seen 5. Neither is
  turned away.
- **`seen` must be a real point in this list,** and each record's `prev` must be the writer's previous record on this
  item. Readers order one person's records by `prev`, so the host can't reorder Bob's votes or edits by holding back a
  receipt.
- **After `close`,** the host refuses new records, and the writer is told. Any item can be closed, not only polls.
- **Edits** are allowed within 15 minutes, measured by the host's "taken at" times, and only while no other author's
  entry sits between the original and the edit. If an edit and someone else's reply race, the host refuses whichever
  breaks the rule, and readers ignore an invalid edit.
- **The owner's own changes** follow the same rule as today: a post's words, a poll's options and its question lock
  once anyone else has commented, voted or answered. Events are the exception. Their time, place or dates can change
  (that's what events need), and answers say which version they were given to.
- **Deleting and removing.** The writer signs `delete`, and the host or an admin signs `remove`. Everything but the
  entry's fingerprint is thrown away: the record bytes, content, salt and earlier versions, so the marker can't reveal
  whose comment it was. `sent` forgets the words too.
- **Deleting a whole item** is its owner's right. It leaves a **tombstone** (the id and "deleted"), so the same item
  can't be put back later with old comments. Readers refuse a tombstoned id.
- **Caps.**
  - Each author has at most **20 entries on any one item.** That counts comments, vote changes and answers, so nobody
    can fill a thread for good.
  - An item has at most **2,000 entries.** Group lists have no total cap: they're read in pages, with **signed
    checkpoints** every 500 entries, so a new member starts from a checkpoint rather than from the beginning.

### One model for everything

| List | Entries | What readers work out from it |
| --- | --- | --- |
| A post or photo | `item`, `change`, `comment`, `edit`, `delete`, `remove`, `close` | the post as last changed; comments in order, newest valid edit winning |
| A poll | as a post, plus `vote` | each person's newest vote (by `prev`), cast on the poll's current version; nothing after `close`. Public: everyone who can see the poll can recount |
| An event | as a post, plus `answer`; the owner's `change` moves it, calls it off or changes its dates; in a group, an admin's `calloff` | each person's newest answer, per date. A change of date, time or place shows earlier answers as "going (said for 7 pm)". Visible to everyone invited |
| A repeating event's dates | a list per date, named by that date's **original start time** (as iCalendar's RECURRENCE-ID), holding its `answer`s and any `calloff` | answers stay with their date even if the pattern changes; each list stays small |
| A group's posts | `item` (by its writer), `remove` | the group's posts, in order |
| A group's members | `join` (by the member), `approve` (by an admin, or by the group's key for groups anyone with the link may join), `leave`, `role`, `remove`, `close` | who's in, who's an admin, whether the group is closed. Nobody is a member without their own signed `join` |

- **Admin actions** carry `role_at`. The host refuses them if that admin's role has changed since, and a thread's reply
  includes the admin's `role` record, so readers need no second call.
- **Removals signed by the group's key** say "removed by the group's owner, Ann".

## 3. Data model (from scratch)

One SQLite database in each site's object. A group's site uses the same tables. Passkeys, sessions, settings and file
storage aren't covered here; `passkeys` gains nothing but its existing public keys, which now also appear in the
identity document.

| Table | One row per | Holds | Indexes |
| --- | --- | --- | --- |
| `self` | (one row) | hosting key (private), current identity document, profile, pending changes and when they take effect | — |
| `people` | person or group met | person key, address, whether checked, identity document and rotation chain, profile (name, thumbnail), highest sequence seen, closed or frozen | address |
| `delegations` | browser key met | browser key, person key, the signed delegation, expiry | — |
| `ties` | person or group, in any state | key; friend (asked, asked me, friends, ended, declined), group (member, admin, owner) or blocked; the name you approved; since; sync point; next sync; failures | next sync |
| `items` | item hosted here (or its tombstone) | id, author, kind, audience, current record and content, head (number, fingerprint, signature), summary for pages, `changed` counter, created and deleted times | `changed`; created |
| `list_pages` | 50 entries of a hosted list | list (item id, plus the date for an event's date lists), page number, entries (fingerprint, author, kind, `about`, `seen`, `prev`, times, running head, record bytes, content, salt) | (list, page) |
| `checkpoints` | 500 entries of a big list | list, number, head, signature | (list, number) |
| `copies` | someone else's item kept for pages | id, host, author, kind, record and content, summary, created and refreshed times, checked point | created |
| `sent` | record signed on this site's devices | fingerprint, host, item, kind, record bytes, content and salt (dropped on delete), receipt, state, next check | item; next check |
| `outbox` | note being sent | kind, the record fingerprint it's about, recipients (or "the item's audience"), how far it's got, due time | due |
| `retries` | recipient a note failed for | note, recipient, attempts, due | due |
| `notices` | thing to tell the owner | kind, the fingerprint it's about (one notice per record, however often it arrives), from, time, read | time |

- **What disappears:** friend_posts, copy_keys, comments, comments_elsewhere and its versions, group_mine,
  group_member_cache, member_notes, refresh_queue, post_audience, per-recipient note rows, and the separate vote and
  answer tables.
- **Copies kept:** the newest 10 per friend and 50 per group, plus anything you've acted on or opened in the last 30
  days, and events that haven't happened yet. That keeps checked points for threads you follow.
- **Copies have one index** (created), so saving or trimming one writes 2 rows, not 3. A friend's or group's page
  finds its copies through `ties` and the copy's host.

## 4. Protocol 2

All calls are signed by the caller's hosting key (section 1). A group's site answers exactly the same calls.

| Call | What it does |
| --- | --- |
| `GET /.well-known/afterwrd` | the identity document: keys only (public) |
| `GET /_p/profile` | the signed profile, to signed callers who may see it |
| `POST /_p/ties` | a signed `tie`: ask, accept, decline, end. A friend link carries a one-time code |
| `GET /_p/items?since=<n>` | items changed since `n` that the caller may see: records, content, summaries, the identity documents, delegations and profiles of their authors, and ids the caller may no longer see. "Nothing new" costs about 2 rows read |
| `GET /_p/items?before=<time>` | older items, a page at a time |
| `GET /_p/items/<id>[?page=<p>]` | one item and a page of its list (newest by default), with each entry's running head, the signed head, the nearest checkpoint, and identity documents, delegations and profiles for the authors on that page |
| `POST /_p/records` | signed records for items here; answers with receipts. A record already taken gets its receipt again |
| `POST /_p/notes` | a note (section 6), keyed by the fingerprint of the record it carries |
| `POST /_p/check` | a list of `{list, n}` points: for each, entry `n`'s fingerprint and running head, or its marker, plus the current signed head |
| `GET /_p/files/<sha256>?k=<link>` | a photo through a per-friend link that doesn't expire. It's tied to the friend's key and checked against `ties` when used (1 row read), so access ends the moment the friendship does |

- **Who may call.** Anyone with a record in a list may still `check` it and `delete` their own records there, even
  after being unfriended, leaving or being removed (section 7). Refusals for lost access say so ("no longer allowed"),
  so the writer's site shows "you can no longer see this", not "missing".
- **Sizes.** As today: 64 KB per request, 8 seconds per call, a post at most 5,000 characters, a comment at most
  2,000. Identity documents and profiles are at most 4 KB, and a `check` covers at most 200 points.

## 5. How pages are built

The pages look as they do now. What changes is where things come from:

| Page | Built from | Calls while you wait |
| --- | --- | --- |
| Home | your own items and `copies`, newest first, 100 at a time | none |
| A thread ("Comments" or "Comment") | `GET /_p/items/<id>` from its host, checked, shown in place; older comments a page at a time | one, to the host |
| A friend's or group's page | their copies, after a quick `since` (skipped if asked in the last minute); older posts with `before` | one, often "nothing new" |
| Your own page and threads | `items` and `list_pages` | none |
| Events calendar | event copies and your own events, with your answers from `sent` | none |
| Notices | `notices` | none |

- **"Comments" or "Comment"** shows whether any comment is visible. Markers alone count as none.
- **Totals on Home** (poll votes, who's going) are the host's summary, checked when the thread is opened. If they
  don't match, the reader sees "Ann's site's totals were wrong" on the post. Counts are split by people you know.
- **Opening a thread** checks the page shown, stores the newest checked point on the copy, and keeps nothing else.
  Rows read are 50 times more plentiful than rows written.
- **After you comment, the thread stays open.** Voting and answering happen in place; the new totals come back with
  the receipt.

## 6. Keeping up to date

| What | How | When |
| --- | --- | --- |
| A friend's new post | **Fat note** from the post's host: the signed item as that friend may see it, with their photo links and the author's documents. Accepted only if the item's `host` is the caller | within a minute or two |
| Changes to friends' posts | the routine pull, `GET /_p/items?since` | every hour (decision 12), and on opening their page |
| A group's new posts | no push; the routine pull, and a `since` pull on opening the group | every hour, and on opening |
| A reply in a thread you're in, an invitation, a change to an event you answered | fat note from the host, carrying the signed record and receipt, checked on arrival | within a minute or two |
| A mention | fat note from the host, **and** a small note from the writer's own site with the receipt (decision 18). If the host's note never comes, the receipt still does, and your site checks the host is showing you that point | within a minute or two |
| A group's @here | fat note from the group, within today's limits; **only one @here per group per day reaches the phone** | within a minute or two |
| Friend asks, ends, a group closing | the signed record as a note; anyone missed sees it at their next pull | minutes, or the next pull |

- **Why fat notes:** they avoid the rush of friends calling back. The 3,000-person run saw 1,873 calls in 9 minutes
  for one post. Each fat note is checked by the receiver, so the sender isn't trusted.
- **Why groups don't push posts:** a busy group of 1,000 would send 50,000 notes a day.
- **The Outbox** keeps one row per note, not per recipient, sends 40 calls per run, and retries failed recipients for
  about two days.
- **Mentions are capped by the writer's key,** not only by the host, since the host sends the note.
- **A closing group keeps answering for 30 days** before its Worker is deleted: its members list (with the `close`),
  `check` ("closed") and deletes of members' own records. Members' sites then mark everything sent there "group
  closed" and stop checking.

## 7. Checking

**The host, when a record arrives:**
- the signatures (record, delegation, identity) and that the author may act here: in the audience, a member, and not
  blocked;
- the `seen`, `prev`, edit and `close` rules, and `role_at` for admins;
- the caps;
- the content, cleaned and limited as today. A signature proves who wrote something, not that it's safe to show.

**A reader, when an item, a thread page or a note arrives:**
1. Each record's signature chain.
2. The list from the nearest checkpoint, or from the reader's last checked point: the running heads, the signed head,
   each `seen` and `prev`.
3. That the list still contains the point checked last time.
4. For admin actions, the admin's `role`.

| What the reader found | Shown as |
| --- | --- |
| All checks pass | as normal |
| The writer deleted it | "A comment was deleted" |
| The host removed it | "A comment was removed by Ann" (or "by Cat, an admin") |
| An entry missing with no marker | "Ann's site left out a comment here" |
| A record whose signature fails | hidden, with "A comment here didn't pass its check" |
| The list breaks part-way (a bad running head, a `seen` or `prev` not in it, a bad signature on the head) | everything up to the break as normal; then "Ann's site sent a conversation that doesn't add up", and the rest hidden |
| The list no longer contains what this reader checked before | a notice on the post: "Ann's site has changed this conversation" |
| A record signed with your own key that your site never sent | a notice to you: "Something was signed as you that you didn't send" |

**A writer, after sending:**
- When you open a thread yourself, your site compares it with `sent` for that item, for free.
- In the background, `POST /_p/check` asks about each of your records **directly**: one row read on the host each.
  The schedule is daily for a week, then weekly for three months, then monthly. Each host gets one call per round,
  covering all your records there.
- Anything wrong becomes a notice:
  - "Ann's site removed your comment on …"
  - "… is missing"
  - "Ann's site hasn't accepted your delete." This one stays prominent and keeps retrying, as do unaccepted `leave`s.
  - "Ann's site didn't take your comment."

## 8. Scale at 1,000

These are planning figures, revised after the review. The scale run (build step 9) is what counts. The assumptions:
- everyone posts 2 items a day; each item gets 10 comments, votes or answers, and its thread is opened by 100
  friends;
- people visit Home 10 times a day and open 5 threads;
- a busy group posts 50 items a day with 20 entries each, a third with a photo; members open the group 3 times a day
  and 5 of its threads.

Free plan per account per day: 5M rows read, 100,000 rows written, 100,000 requests. Durable Objects count their own
requests on top of these.

### A person with 1,000 friends

| Per day | Requests in | Rows read | Rows written |
| --- | --- | --- | --- |
| Friends' new posts as fat notes (2,000) | 2,000 | 6,000 | 4,000 |
| Friends' hourly pulls of your items (5.2 each) | 5,200 | 16,000 | — |
| Your copies changing, and trimming to 10 a friend | — | — | 8,000 |
| Your own pulls (sync point written only when something changed) | — | 5,000 | 3,000 |
| Photos in your posts seen by friends (about 1,000) | 1,000 | 1,000 | — |
| Threads on your items opened (200), records on them (20), replies to you | 270 | 3,000 | 200 |
| Background checks, both ways | 300 | 1,000 | 300 |
| New people's documents and delegations | — | — | 500 |
| Your own visits, pages and the 30-second "new" check | about 1,000 | 2,000 | 100 |
| **Total** | **about 9,800 (10%)** | **about 34,000 (0.7%)** | **about 16,000 (16%)** |

- **Day one with 1,000 friends:** 10 copies each, about 20,000 rows written (20%).
- **The Outbox** sends about 2,000 fat notes a day, over about 50 runs.

### A group of 1,000 members (on its creator's account)

| Per day | Requests in | Rows read | Rows written |
| --- | --- | --- | --- |
| Pulls: hourly, and on opening | 6,500 | 45,000 | — |
| Threads opened (5,000): one page row, the item, the authors' documents | 5,000 | 75,000 | — |
| Photos in group posts (about 17 posts, about 600 members each) | 10,000 | 10,000 | — |
| Records in (about 1,050): page row, item head, indexes | 1,050 | 8,000 | 6,300 |
| Notes out: about 5,000 replies to participants, in about 1,000 notes | — | 2,000 | 2,000 |
| Background checks (one row per record checked) | 1,000 | 30,000 | — |
| **Total** | **about 23,500 (24%)** | **about 170,000 (3.4%)** | **about 8,300 (8%)** |

- **With the creator's own site,** the account is at about **34% of requests, 24% of writes and 4% of reads.**
  Requests are the limit that matters for creators.
- **The warning to creators (decision 13)** is based on activity, not member count: when their account has used over
  half of any daily limit on three days in a week. Sites count their own requests and rows in memory, for free.
- **Being a member** of a busy group adds about 100 rows written a day to your own site.

### Worst cases and limits to watch

- **A 1,000-member poll whose thread everyone opens:** about 60 rows each (40 page rows, plus the documents for the
  page shown), 60,000 in all.
- **Someone opening a big thread over and over** is held by each key's daily serving allowance (section 9).
- **An @here to 1,000:** one Outbox row and 1,000 calls over 25 runs.
- **Two limits not yet measured:**
  - Durable Objects' wall-clock time on the free plan.
  - The 6 simultaneous outgoing connections per run, which can stretch a 40-call Outbox run to about 35 seconds when
    friends are slow.

  The scale run must measure both.

## 9. Limits and caps

| Limit | Value |
| --- | --- |
| Friends | 1,000 (asks beyond that are refused, with a clear message) |
| Group members | 1,000 |
| Entries per item | 2,000; at most 20 per author per item |
| Serving allowance | each key gets a daily allowance of rows served (threads, pulls, checks), counted in memory so it costs no rows; over it, calls are refused until the next day |
| Friend asks | asks made with the owner's own link don't use strangers' waiting places; declines are remembered by key; a second use of a friend link is shown to the owner; introductions carry the person's key |
| Records, notes and mentions | today's daily caps, applied per key; mentions capped per writer's key; one @here a day per group reaches the phone |
| Sizes | post 5,000 characters, comment 2,000, request 64 KB, identity document and profile 4 KB, `check` 200 points |

## 10. What it does not protect against

- **Separate versions of a conversation.** A host can show one version of a thread to Bob and another to Cat, for as
  long as they never compare. The mention receipt (section 6) catches it where it hurts most: a reply aimed at someone.
  Fully stopping it would need readers to compare notes on every read, which was rejected on cost.
- **Made-up people.** A host or a group's creator can make keys with any names and pictures, and they'll vote, answer
  and join with valid signatures. Counts are split by who you know, and strangers are labelled, so this is visible,
  not convincing. Nobody can forge a *real* person's signature.
- **Refusing.** A host can refuse a record in the first place, or refuse a `leave` or `delete`. The writer is told
  prominently; readers aren't.
- **A bad release or a taken-over hosting account** can misbehave as a host and can steal the hosting key. It can't
  sign as the owner, except by serving a harmful page while the owner is using their site.
- **A stolen, unlocked device or a compromised Apple or Google account** can act as the owner until the owner removes
  that passkey. Removal waits 7 days, but the recovery code can cancel the thief's changes.
- **Taking a site offline.** Anyone can take a workers.dev site offline until midnight UTC with about 100,000 requests.
  Refused requests count too, and workers.dev can't have firewall rules.
- **Leaks are provable (decision 1).** A kept copy of signed words proves who wrote them. Widening an item's audience
  makes earlier comments provable to new people, so the owner is warned before widening. `tie` records make
  friendships provable to anyone who's shown them.
- **Metadata.** `seen` shows how up to date a writer was, and `mentions` shows keys to every reader. Photo files are
  identified by their SHA-256, so someone holding a photo can tell it was in a post.

## 11. Processing cost

**Measured in workerd (build step 1, 20 Nov).** The test was a throwaway Worker with a SQLite Durable Object, run with
`wrangler dev` (4.156.2) on this Mac. Workerd's clock only moves in whole milliseconds, so each figure is the average
of 3,000 operations, over three runs, which agreed to within 10%. The record was a 2.1 KB comment.

| Operation | Time |
| --- | --- |
| Ed25519 sign | 0.010 ms |
| Ed25519 check | 0.021 ms |
| Passkey check (P-256): SHA-256 of the client data, then the ECDSA check | 0.026 ms |
| Importing a public key (Ed25519 / P-256) | 0.002 / 0.004 ms |
| SHA-256, WebCrypto, 2 KB | 0.002 ms |
| SHA-256, synchronous JavaScript (for use inside `transactionSync`), 2 KB / 150 bytes | 0.023 / 0.003 ms |
| Checking a 50-entry page (50 signatures and 50 running heads) | 1.2 ms |

All of these are faster than the Node figures from the earlier test. The synchronous SHA-256 matched WebCrypto on
every test input.

| What | Allowing double on Cloudflare |
| --- | --- |
| A signed call | about 0.05 ms |
| A record's chain, uncached: record, delegation, passkey, identity, imports | about 0.2 ms |
| The same, with the delegation and identity cached | about 0.05 ms |
| A 50-entry thread page | about 2.5 ms |
| A pull with 10 changed items | under 1 ms |

**Appending, under load.** 300 appends to one list were sent in waves of 100 at once. Each awaited something first, as
a signature check does, and then appended inside one `transactionSync`. Every one got a unique number, 1 to 300, with
no gaps, for both layouts. Each append added about 0.2 ms to a request.

**Rows, as counted by SQLite in the Durable Object:**

| | One row per entry (with a fingerprint index) | Pages of 50 |
| --- | --- | --- |
| Rows written per append | 4 | 2 |
| Rows read per append | 2 | 4 |
| Rows read to load a 300-entry list | 300 | 6 |

Pages win on both reads and writes, even though each append rewrites a page of up to 75 KB. Section 8's figure for
records arriving at a group (6 rows written each) is therefore high: it's about 4 with the item's own row and index.

Pages run inside the site object, which got 30 s of CPU per request on the free plan when tested on 17 Nov. Rows and
requests are the limits that bite, not processing. **Still unmeasured:** these figures are workerd on this Mac;
Cloudflare's machines will differ, which is why the table allows double. Wall-clock limits and connections per run
are for the scale run (build step 9).

## 12. Migration (later)

Not designed yet, by choice. The likely route is today's "Download everything" and import:
- each owner signs in once to make their passkey-backed keys;
- their browser signs their own items, and their comments elsewhere from today's tables;
- hosts rebuild lists as writers' sites re-send records in their original order;
- old comments never re-signed are decision 9.

It will be a breaking migration: a holding page, and no rollback.

## 13. Build order (each step tested before the next)

1. **Measure in workerd:** Ed25519 and P-256 (passkey) checks, SHA-256, and a synchronous SHA-256 inside
   `transactionSync`. **Done 20 Nov** (section 11): all well within budget, appends under load never share a number,
   and pages of 50 write fewer rows than one row per entry.
2. **Keys:**
   - passkey-signed delegations at sign-in;
   - browser keys;
   - the hosting key;
   - identity documents, profiles and the recovery code;
   - 7-day changes;
   - RFC 9421 signed calls.

   Test a lost device, a recovery, a takeover attempt and a site move.
   **How step 2 is being built** (branch `afterwrd-2`, from `scale-fixes`, 20 Nov):
   - **2a.** The signing library, shared by browser and Worker (`public/static/signed.js`), plus `src/signed/identitychain.js`
     for checking chains, with unit tests that include a software passkey. **Done 20 Nov:** 45 tests in
     `test/e2e/keys.mjs`, run with the `forged` suite; type checks clean.
   - **2b.** New tables and the hosting key. **Done 20 Nov:** migration `0026_keys.sql` adds `own_identity`,
     `identity_seen` and `delegations`. The name `people` was already taken by the Facebook archive, so others' identity
     documents will get their own table in 2e. The hosting key is in `settings` (`hosting_key`), with the site's other
     keys, so it's never in a download. `src/owner/keys.js` holds all of it.
   - **2c.** Setup and sign-in. **Done 20 Nov**, and tested end to end in Chrome with a virtual passkey:
     - **A site's first passkey goes on to a "Your recovery code" page** (`/_admin/keys`). The browser makes the
       code and shows it once. After a tick ("I've kept it"), **one passkey prompt** signs the first identity document
       (every passkey the owner has, the recovery key and the hosting key) and this browser's delegation together.
       A brand-new site therefore asks for two prompts: making a passkey can't sign anything else at the same time.
     - **Signing in** makes a new browser key (`public/static/browserkey.js`, in IndexedDB, not extractable). The
       sign-in prompt itself signs its 30-day delegation: the challenge is made from the server's nonce and the
       delegation's fingerprint, so it's still single-use.
     - **Ending browser keys.** Signing out, signing out everywhere and removing a passkey end their browser keys
       here at once. Every record goes out through the owner's own site, which refuses anything signed by a key it no
       longer lists, so that's effective revocation even though the delegation would still check elsewhere until it
       expires.
     - **An older site** gets the recovery-code page at its next sign-in, with "Not now".
     - **A passkey added through a device link** signs in, but its browser can't sign until the passkey is added to
       the identity (2d).
     - **Two files are now public:** `/static/signed.js` and `/static/browserkey.js`, because the sign-in page needs
       them. Friends' sites from before afterwrd 2 will report them as unexpected in their checks.
   - **2d.** Changes to the identity. **Built 20 Nov** (`src/owner/keys.js`, Your devices, `public/static/passkey.js`,
     migration 0027), with 14 end-to-end checks in `admin.mjs`. How it turned out:
     - **"Add a device" on a device that signs** asks for one prompt, which signs the link's enrolment. The new device
       makes its passkey, then gets a "One more step" page: one prompt signs the identity document adding it and its
       browser key. Without that prompt (it was skipped, or the link came from elsewhere), the device signs in and shows
       "can't sign for you yet" until "Let every passkey here sign for you" on a device that signs.
     - **Removing a passkey** from Your devices stops it signing in at once, and stops it signing after 7 days, which
       Your devices and Home (on every device) show, with Cancel.
     - **Recovery code:** "Use my recovery code" makes the passkeys on the site the ones that sign, after 7 days,
       cancellable only with the code. "Make a new recovery code" also waits 7 days.
     - **One change at a time:** while a change waits, nothing else changes, including a new device joining (it signs
       in, but can't sign until the change is done or cancelled).
     What was planned:
     - adding a device through today's device links: the link's maker signs "allow whichever passkey uses token T",
       and the new passkey signs that it used T;
     - removing passkeys or changing address takes 7 days and can be cancelled;
     - recovery with the code.
   - **2e.** `/.well-known/afterwrd` and `/_p/profile`, the `people` cache, and RFC 9421 signed calls (the library
     only: routes switch over in step 3). **Built 20 Nov:**
     - **`/.well-known/afterwrd`** is public and carries the identity chain only: keys, the address and a recovery
       key, with no name or picture.
     - **The profile** holds only the name for now; the picture thumbnail comes with the pages in step 4. It's signed
       in the background by a browser that signs for the owner, with no prompt, whenever the name changes or the
       signing key is within a day of running out.
     - **`/_p/profile`** answers only signed calls from friends' sites. Until step 3's ties replace friendships, a
       friend is a site the owner approved, recognised by its address. That address is checked before anything else,
       so a stranger can't make the site fetch anything.
     - **Signed calls** (`src/signed/signedcalls.js`) use RFC 9421 with Ed25519. They cover the method, the full address, an
       `Afterwrd-From` header naming the caller's site, and a digest of the body, all checked against the receiver's own
       address. Clocks may differ by up to 5 minutes. The signature base can't be mistaken for afterwrd's own signed
       things, because of its structure and its `tag="afterwrd"`.
     - **Other people's identities** go in a new `identities` table (migration 0028), since `people` was already
       taken. They're learnt from the person's own address or passed along. The site keeps the longest chain that
       reads cleanly, notes when it first saw each document, and freezes an identity seen in two versions.
     - **Tests:** 15 unit checks in `keys.mjs` (calls replayed to another site or address, old calls, changed bodies,
       wrong keys, profiles) and 7 in `feed.mjs`, where Bob's site gets Ann's profile with a signed call.
   - **2f.** End-to-end tests with Chrome's virtual authenticator.

   **Identity details settled while building:**
   - **A person's id** is the fingerprint of their first identity document, which never changes (Bluesky's `did:plc`
     works the same way).
   - **The 7 days** run from when each site *first saw* the change, never from a time written in it, so backdating
     can't skip the wait.
   - **A change made with the recovery code can only be cancelled with the recovery code.** A change made with a
     passkey can be cancelled by any passkey from before it, or by the code. So a thief holding a passkey can't keep
     cancelling the owner's removal of it: the owner uses the code.
   - **A cancel counts if it was first seen before the change took effect,** however late the chain is read later.
     The tests caught this: an earlier version let a cancelled removal take effect for anyone reading after the 7 days.
   - **Getting back in through Cloudflare** (recover.js) restores signing in, but not the identity. Afterwards the
     owner can read, but signing needs the recovery code or an old passkey.
3. **Records and lists** on one site:
   - `seen` and `prev`;
   - receipts;
   - pages and checkpoints;
   - edits, deletes, removals and tombstones;
   - caps.

   Include a full suite of bad hosts and bad writers, and many records at once.
   **How step 3 is being built** (branch `afterwrd-2`, 20 Nov):
   - **3a.** Records (`src/signed/recordcheck.js`, pure): making one in the browser (signed by the browser key, with the
     content and its salt beside it) and checking one anywhere: the shape, the signature, the delegation behind it,
     and the content against its salted fingerprint.
   - **3b.** Lists (`src/signed/lists.js`, pure):
     - the running fingerprint;
     - receipts (the host's signature on a head);
     - what a reader checks: every running fingerprint from a checkpoint or its last point, the signed head, each
       record's `seen` (a point in this list) and `prev` (the writer's previous record here);
     - the edit rules, by the host's "taken at" times and positions;
     - `close`, deletes and removals, admin roles, and the per-person cap;
     - what each kind of break is shown as.
   - **3c.** The host's side: migration with `lists`, `list_pages` (50 entries a row) and `checkpoints`. Adding an
     entry is a compare-and-swap. Read the head, work out the new one, then write it in one batch that only succeeds
     if the head hasn't moved, and retry if it has. The site's database wrapper runs a batch as one transaction but
     can't run code in the middle of one. The result: no two records get the same number, and none is lost. There
     are also receipts, reading a page, and checkpoints.
   - **3d.** Tests: bad writers (forged, replayed, re-ordered, over the cap, edits too late or after a reply) and bad
     hosts (a record dropped, one changed, the list re-ordered, a head that doesn't match, a list that no longer
     contains what a reader saw). Plus many records arriving at once.

   **Built 20 Nov** (uncommitted): `public/static/records.js`, `src/signed/recordcheck.js`, `src/signed/lists.js`, `src/signed/listhost.js`,
   migration 0029, and `test/e2e/lists.mjs` (47 tests, in the `forged` suite). Not yet connected to any page or route:
   that's step 4. What building it changed:
   - **Records are checked against the writer's identity as it was when the host took them** (identitychain.js gained a
     history, and `documentAt`). Otherwise a comment from a laptop whose passkey was removed later would fail its
     check for every new reader. A passkey vouches for what it allowed while it was in effect, and nothing after.
   - **Records for the same item take turns in the site's object, with compare-and-swap underneath.** Swapping alone
     failed the test of 60 comments arriving at once: each round of retries let only one through. The host also
     trusts the running fingerprints it stored itself, instead of working out every one again on each new record.
   - **A host acting with its hosting key isn't held to the "follows your last record" rule.** It's not a writer with
     records of its own.
   - **A reader compares the fingerprint of the record actually sent with the list's,** whether or not the record
     checks, so a host that swaps in a different record is caught as "doesn't add up", not just "failed".
   - **Deleting a whole item** wipes its list and keeps a tombstone (`lists.deleted_at`). The same item can't be put
     back, with or without its old comments.
   - **A new reader of a list longer than 500** starts from the newest signed checkpoint.

   **Settled while planning:**
   - **A writer's `delete` stays signed in the list, and shows who deleted.** Only the deleted record itself loses
     everything but its fingerprint. A reader's site can tell the writer deleted it, but the page only says "A comment
     was deleted". Dropping the `delete` too would let a host pass off its own removal as the writer's.
4. **Items, copies and pages:** Home, threads behind the button, polls, events (and their date lists), friends' pages,
   with pages looking as they do now.
   **How step 4 is being built** (branch `afterwrd-2`, from 20 Nov). It replaces today's posts, comments, feeds and
   friends' calls in place: no old and new side by side. **The pages are rewritten around the new model too** (Ste,
   20 Nov), not fed through an adapter over the old `posts` table. They keep how they look and behave now, plus comments
   behind the button. The branch can't be released before migration (step 10)
   anyway, and there's no unsigned mode. The Facebook archive (read-only, the owner's own) stays as it is. Each part
   ends with the suites it touches rewritten and passing:
   - **4a. Your own posts as items.** The composer's post is an `item` record, signed in the browser and hosted in
     `lists`. Home and post pages read your items. Your own comments, edits and deletes on them are signed. Comments
     go behind the "Comments" or "Comment" button. Photos stay as files, named in the record by fingerprint.
     **4a in detail (spec, 20 Nov):**
     - **Storage (migration 0030).** `items` holds one row per item this site hosts, for pages:
       - id (the list's id);
       - author;
       - type (`post`, `poll`, `event`);
       - current content (JSON, after any `change`);
       - created (taken) and `changed` times;
       - a summary (`some_comments`; poll totals; going counts);
       - indexed by created.

       `lists` and `list_pages` stay the record of truth; `items` is what pages read. Photos stay in the media store
       by SHA-256. A post's photos are named in its content ({hash, thumb, width, height}) and get a `media` row, so
       `/files/<hash>` serves them as now.
     - **Writing.** The composer (`compose.js`) builds the content, signs an `item` record with the browser key
       (`browserkey.js` `savedKey`, `records.js` `makeRecord`) and posts `{sent}` to `POST /_admin/items`. The site
       takes it with `takeRecord` (host: the owner's person and hosting key; lookups: the owner's own identity and
       delegations, and others' from `identities` and `known_delegations`), then adds the `items` row and photos'
       `media` rows. Comments, edits, deletes, votes, `close` and `change` on the owner's own items work the same
       way: `POST /_admin/items/<id>/records` `{sent}`, which updates the item's summary and content.
     - **A browser that can't sign** (no browser key: signed in before signing was set up, or a browser without
       Ed25519) is told so, and offered "Set up signing" or "Sign in again". Nothing unsigned is taken. Signing is
       done by JavaScript in the browser, which every signed-in browser already runs (passkeys need it), so this
       changes nothing in practice. Comment forms just no longer have a plain-form fallback.
     - **Pages.** `src/views/items.js` has `itemCard` (the same markup as today's own `postCard`, so it looks the
       same), the "Comments" or "Comment" button, and the thread drawn from the list's entries (the same markup as
       today's `thread`), with markers for deleted and removed comments. `GET /posts/<id>` shows one item with its
       thread open. Home's own posts come from `items`, newest first. The Posts page's "afterwrd" filter lists
       items, while Facebook's posts stay on their old pages.
     - **Tests.** `posts.mjs` and `comments.mjs` are rewritten for items: writing, photos, comments behind the
       button, edits, deletes, polls on your own posts, and refusing anything unsigned.
     **4a progress (20 Nov, uncommitted on `afterwrd-2`):**
     - **Built:**
       - migration 0030 (`items`, with `author_last` for the signed forms);
       - `src/posts/items.js`: creating items, records on them (`/_admin/items`, `/_admin/items/<id>/records`), working
         each item out again from its list, the thread, and the lists for Home and Posts;
       - `src/views/items.js`: the item card and thread, the same markup as today, comments behind the button, every
         form signed;
       - `public/static/ui/sign.js`, which signs forms, hooked into `inplace.js` for forms sent in place and the
         ordinary way;
       - `ui/threads.js`, which opens comments in place;
       - the composer signing plain posts (polls still go the old way until 4d);
       - Home, `/posts/<id>` and the Posts page (signed posts mixed in by date, each page down to the previous page's
         oldest) reading items.
     - **Working in the browser** (posts suite): writing a post; it showing first, as yours; Edit and Delete behind
       the V; editing with "Edited" and what it said before; keeping its address.
     - **Photos (Ste, 20 Nov): each photo in a post is its own item,** keeping today's behaviour:
       - Each photo has its own page and its own comments, and one photo can be deleted from a post while the rest
         stay.
       - The composer signs one `item` record per photo first (content `{type: "photo", hash, thumb_hash, width,
         height, size}`), then the post, whose content lists them: `photos: [{item, hash, thumb_hash, width,
         height}]`.
       - The site takes the photos, then the post. Each photo's `media` row carries `item_id`, and a small
         `item_photos` table (photo item → post item, position) lets a photo's page show its post and page through
         the post's photos.
       - Deleting one photo: a `delete` on the photo's own list (its comments go with it), then a `change` record by
         the owner on the post, with its new `photos`. A `change` is the owner's, with no 15-minute limit: it isn't
         changing anyone's reply.
       - Deleting the post deletes its photo items too.
     - **Done since:**
       - photo items (migration 0030: `media.item_id`, `item_photos`; the composer signs each photo, then the post; the
         photo page shows its post, pages through it, and has its own signed comments and a signed "Delete photo",
         which signs a delete and a change);
       - refusing to edit a post with no photos down to no words;
       - the cap never blocking a delete: someone at 20 entries on a post could otherwise never delete it;
       - a signed post is redrawn from its own page, so comments stay open after commenting;
       - opening comments in place puts back half-written words;
       - the page's "can still be edited" matches lists.js: deleted records aren't anyone's;
       - old photo comments are kept off signed photos.

       `posts.mjs` (54) and `comments.mjs` (51) are rewritten for items and pass, with core and forged. Behaviour
       changes:
       - a photo's comments are now its own, so a Facebook copy of the same picture no longer shows them;
       - a link to a comment goes to the post's own page.

       Left for later: notifications for comments on signed posts (4c), friends' comments (4b), and the old "30
       comments in ten minutes" limit (the per-person cap of 20 per item covers a single post; across posts, see the
       threat model's per-key allowances).
     - **Still to do in 4a:**
       - refuse editing a post with no photos down to no words;
       - photos inside items: a `media.item_id` link, so a photo's page shows its post, "in=post" paging and ✕ back
         to `#i-<id>`;
       - what becomes of photo comments, and of deleting one photo from a post (a `change` record);
       - rewriting the old-table parts of `posts.mjs` (the edit cap is now the per-person cap of 20 entries; the 15
         minutes checked through the page; the API checks against `/_admin/items` with unsigned, forged and
         cross-site posts; deleting a post takes its files, list and album) and `comments.mjs` (comments on your own
         posts through the signed thread);
       - then core and the full suite.
   - **4b. Friends.**
     - Ties keyed by person: the friend link and handshake exchange identities, and `ties` replaces `connections`.
     - Protocol 2 routes, signed calls only: `/_p/items?since`, `/_p/items/<id>`, `/_p/records`.
     - `copies` for friends' items on Home.
     - A thread opens from its host and is checked.
     - Commenting on a friend's post: signed in the browser, passed on by your own site, kept in `sent` with its
       receipt.
     **4b in detail (Ste, 20 Nov: keep making friends as it is, no cruft):**
     - **Making friends stays as it is:** friend links, asking, introductions, approve and decline, removing. When a
       friendship is made, each site learns the other's identity (`/.well-known/afterwrd`, checked at the friend's
       address) and their signed profile, and ties it to that friend (`connections.identity`). Existing friends are
       tied the first time their site is asked anything. **In 4e, the per-friend passwords (`their_key`,
       `key_hash`) and every old `/_peer` route are removed** once nothing uses them, and friends are recognised by
       their identity alone. Nothing old is left behind.
     - **Host side (signed calls only, from friends' sites):**
       - `GET /_p/items?since=<t>`: the owner's posts changed since `t` that the caller may see. Each comes with its
         first record as signed, its words now, whether it has comments, its photos (with per-friend links to the
         files, as today), where its list is up to, and the delegations behind its records. "Nothing new" costs a
         row or two.
       - `GET /_p/items/<id>`: the whole list, with the signed head, plus the delegations and identity chains (and
         signed profiles) of everyone in it, so a reader can check comments from people it doesn't know.
       - `POST /_p/records`: a friend's site passing on its owner's signed record (a comment, edit or delete) with
         its delegation. Taken only if the record's author is that site's own identity. Answers with the receipt.
     - **Reader side:**
       - `copies` holds friends' posts for Home, pulled with `since` alongside today's refreshes. Each item's
         record is checked on arrival.
       - Friends' posts show on Home with the same markup as today's friends' posts, comments behind the button.
       - `/friend/<id>/posts/<item>` reads the list from the friend's site, checks it (`checkList`), and shows the
         thread with markers.
       - Commenting is signed in the browser (host: the friend's identity) and sent to the owner's own site
         (`/_admin/friend/<id>/items/<item>/records`), which passes it on with a signed call and keeps it in `sent`
         with the receipt.
     - **Storage (migration 0031):** `connections.identity`, `copies`, `sent`.
     - **Tests:** `feed.mjs` (friends seeing posts, comments across sites, a host's changes caught), `move.mjs` and
       the friend parts of `mentions.mjs` (mention notes themselves are 4c).
     **4b progress (20 Nov, uncommitted):**
     - **Built:**
       - migration 0031 (`connections.identity`, `items_since`, `items_checked_at`; `copies`; `sent`);
       - `src/signed/calls.js`: signed friend calls; `friendPerson` ties a friend to their identity lazily, at their address;
         `friendCalling` checks the caller's address is a friend's first;
       - `src/friends/friendhost.js`: `/_p/items?since`, `/_p/items/<id>`, `/_p/records`, which keeps friends' delegations
         in `known_delegations` and takes only the calling site's own owner's records;
       - `src/friends/friendcopies.js`:
         - `pullItems`, `pullFriends` (hourly, in the background after Home) and `pullNew` (while Home waits, for
           friends never fetched);
         - `friendThread` (reads the list from the friend's site, learns everyone's identity and signed name, runs
           `checkList`, notices a changed conversation via `copies.checked_n`/`checked_head`);
         - `relayRecord` (`/_admin/friend/<c>/items/<id>/records`, which keeps `sent` with the receipt);
       - views: `friendItemCard` and `friendItemPage`, with markers for failed checks; cards marked `data-own-page`
         are redrawn from their own page (`inplace.js`).
     - **Working between real sites** (`feed.mjs`): Bob's site asks Ann's for her signed posts (signed calls, 200;
       refused before approval) and shows them on Home.
     - **Done since:**
       - a friend's photo pages for their photo items (`/friend/<c>/posts/<id>/photos/<n>`, paging, ✕ back), with
         the photo's own checked comments;
       - the friend's picture on their cards;
       - their signed posts on their page;
       - commenters named on the owner's own posts (`namesFor`: friends' names, others' signed profiles);
       - the identity column renamed `connections.identity` (`person` clashed with the Friends page's Facebook
         match).
     - **`feed.mjs` now passes up to the download section,** with the cross-site comment story rewritten for signed
       comments: commenting, the receipt in `sent`, the host naming the commenter, the post locking, editing across
       sites, a late edit and an edit of someone else's comment refused, deleting. Two new checks: **a host that
       rewords a comment is caught** ("didn't pass its check") and **a host that drops one is caught** ("doesn't add
       up", fine again once restored).
     - **Finished since (20 Nov):**
       - **Download everything** now includes:
         - signed posts and photos, with their comments worked out from their lists;
         - your comments on friends' posts, from `sent`, at the same address as the host's copy
           (`<post>#<record fingerprint>`);
         - a new `signed.json`: your identity (keys only), every list as signed, and your sent records with
           receipts.

         `feed.mjs` checks Ann's signed comment and Bob's copy are the same record.
       - **Moving a site** refuses a download with signed posts, saying why, with nothing moved
         (`about.signed`). Identity moving is a step of its own (see below). `move.mjs` tests the refusal; its other
         checks wait behind `MOVE_IDENTITY`.
       - **A friend's albums** open signed photos on their signed photo page (`share.js` `afterwrd:item`, a redirect
         in `friendPhoto`; `fromFriend` passes redirects through).
       - **`feed.mjs` passes in full (174).** Its new-post-note and Outbox checks wait behind `NOTES_4C`, which 4c
         switches back on. Its old refresh-protocol checks are replaced by the signed `since` ones.
       - **`mentions.mjs` is 4c's,** since mentions are notes and need friends named by identity.
     - **Step added: moving a site with its identity,** after 4c. The old site signs the change of address and an
       enrolment for the new site's passkey; the new site takes the signed lists as they are; the 7-day wait applies.
       Then `MOVE_IDENTITY` is switched on and `move.mjs` is rewritten for signed posts.
     - **Was still to do in 4b (now done):**
       - **Download everything for signed data:** `export.js` TABLES and `public/static/export/main.js`. `posts.json`
         should include signed posts with their comments (from their lists), and `comments-elsewhere.json` should
         come from `sent`, with the same address on both sides (the record's fingerprint). Also add the raw signed
         lists, so a download can be checked. `feed.mjs`'s download section stops here.
       - **Moving a site** with signed data needs the identity to move too (a signed change of address), so it's
         for later. `move.mjs` should say so plainly meanwhile.
       - **A friend's albums** should open signed photos on their signed photo pages (today the old photo page offers
         an old comment box, which the host rightly refuses).
       - the friend's picture on their cards (done), and their page (done);
       - rewriting `feed.mjs`'s old-table checks (comments across sites through the signed thread, Ann's `sent` copy,
         edits across sites; notes and Activity counts wait for 4c), `move.mjs` and the friend parts of
         `mentions.mjs`.
   - **4c. Notes:** fat notes for new posts, replies and mentions, carrying signed records; the Outbox keeping one row
     per note.
     **4c in detail (20 Nov; choices made while building, for Ste to check):**
     - **One call, `POST /_p/notes`,** signed, from friends' sites only (`friendCalling`). Two kinds:
       - `item`: a friend's new post, exactly as `/_p/items?since` sends it (record, content, this friend's photo
         links, delegations). Taken only if the record is the calling site's own owner's, on their own site. It's kept
         in `copies` at once (no call back), so Home and the live bar have it.
       - `comment`: a comment on an item the caller hosts, with its entry (`n`, `taken`, the head before it) and the
         receipt. The receiver works the head out again and checks the receipt with the host's hosting key, then the
         record against its writer's identity and delegation (both carried in the note, as `/_p/items/<id>` does).
     - **Mentions ride on the record.** A post's `item` note goes to every friend; a friend whose identity is in the
       record's `mentions` is told they're mentioned. A comment's note goes to those it mentions and to everyone
       else who has commented there, apart from its writer. The receiver decides what it is: a mention if it names
       them, "also commented" if they've commented there (`sent`), otherwise nothing.
     - **Who may be mentioned** is checked by the host, which refuses the record otherwise (it can't strip a signed
       list): on your own post, your friends and anyone already in its thread; on a friend's post, its writer and
       those already in its thread. The record carries person ids; its content carries `mentions: [{name, person}]`
       for showing them.
     - **The owner's own notifications** for signed posts come from a new `notices` table (one row per record and
       kind, so a note sent twice counts once): friends' new posts (for the live bar only), comments on your posts,
       replies after yours, and mentions. `inbox` stays only for the old kinds until 4e.
     - **The Outbox** gets one row per note (`fat_notes`: the item, the record, its recipients or "every friend", how
       far it's got) and a `note_retries` row per recipient that failed, tried again after 1 and 5 minutes, half an
       hour, 2, 6 and 12 hours and a day (about two days). Notes are built for each recipient as they're sent (photo
       links are per friend), and signed with the hosting key.
     - **Phones** buzz for mentions only, within today's allowances (`pushAllowed`), as before.
     - **Left for step 5:** the writer's own site also sending a mentioned person the receipt (decision 18), since
       the writer and the person mentioned needn't be friends; and per-key mention caps (step 8).
     **4c progress (20 Nov, uncommitted):**
     - **Built:**
       - migration 0032 (`notices`);
       - `src/copies/notes.js`: `POST /_p/notes` (`item` and `comment` notes, checked on arrival), queueing them, building
         each for its recipient, and notices for comments on your own posts;
       - the Outbox's `fat_notes` and `note_retries` (`sendNotes`), sharing each run's 40 calls with the old queues;
       - mentions by identity: the @ list carries `person`, the composer and comment forms sign them into the record
         (and `{name, person}` into its content), the host refuses mentions its words don't say or of people who can't
         see it, and cards and threads show them;
       - Notifications, its count and the live bar reading `notices` (the live bar counts new comments on open signed
         threads too);
       - friends tied to their identity when the friendship is made (`connect.js`), not only at the first pull;
       - a friend's site sending its owner's signed name with each record it passes on (`/_p/records` `profile`),
         which the host keeps and passes on with the thread, so everyone in it can name them.
     - **Tests:** `feed.mjs` passes in full again (190, `NOTES_4C` gone), with new checks for comment notes, the live
       bar and Notifications; `mentions.mjs`'s friends half is rewritten for signed posts (56), including forged
       notes from a friend's site (someone else's post, a receipt that doesn't check, unsigned). Its groups half is
       unchanged until step 6.
   - **4d. Polls and events:**
     - votes and answers as signed records;
     - events' date lists;
     - the calendar;
     - public polls and who's going.
     **4d in detail (20 Nov; Ste: closing a poll stops votes only, comments carry on; all of 4d in one commit):**
     - **Scope:** polls and events on your own posts, between friends. Group polls and events stay as they are until
       step 6, and so do repeating events and their date lists (only groups have those).
     - **Polls.** The composer signs the poll into the post's content (`poll: {options, multiple, closes_at}`).
       - A vote is a `vote` record: content `{choices: [n…]}` (none takes it back), `version` the poll's version (its
         `item`; nothing changes a poll today).
       - Closing a poll is a new kind, **`end`**, the owner's alone, with no content: votes stop, comments carry on.
         A whole-post `close` keeps its meaning for later. A closing time stops votes by the host's "taken at" time.
       - The host refuses a vote that isn't a fair answer (options it hasn't got, more than one where one is asked
         for), after `end` or the closing time, or on an old version. Readers count each person's newest vote,
         ignoring any the host shouldn't have taken.
       - **Polls are public** (agreed): everyone who can see one sees who chose what. Home shows the host's totals
         (kept in `items` and sent with `/_p/items`); a poll's own page counts again from the checked list, and says
         so if the host's totals were wrong.
       - Votes tell no one, as now.
     - **Events.** An event is an item with content `{type: "event", text, event: {title, starts_at, ends_at, all_day,
       time_zone, place}}`, and `audience: {kind: "invited", fp}` in its record. `fp` is a salted fingerprint of the
       guests' person ids, worked out in the browser. The salt and the guests stay on the host (`item_guests`), and the
       host checks the fingerprint against them.
       - Inviting more, taking an invitation back, changing the time or place, and calling it off are the owner's
         `change` records, each carrying the event as it now is and the new audience fingerprint. Its words change
         with `edit`, as a post's do.
       - An answer is an `answer` record: content `{answer: "going" | "maybe" | "no"}`, `version` the event's latest
         `change` (or its `item`). The host takes it only from a guest, while it's neither off nor over. An answer to
         an earlier version shows as "going (said before it changed)".
       - **Everyone invited sees who's going, might go and can't** (decision 15).
       - **Only guests see it:** `/_p/items?since`, `/_p/items/<id>`, `/_p/records`, photo links and notes all check
         the caller is a guest. Someone whose invitation was taken back is told in `since`'s `gone`, from a small
         `item_uninvited` list, so nobody else learns the event exists.
       - The owner's changes to their own items aren't held to the 20-entries cap (inviting people one by one would
         hit it); their edits and comments are.
     - **Notes:** the `item` note goes to guests only and is kept as an invitation. A new `change` note (the signed
       change with its receipt) goes to guests who haven't said no, and updates their copy: "Changed" or "Called off",
       on Notifications and phones, as now. Taking an invitation back sends `gone`, and their copy goes.
     - **The calendar** reads your own events from `items`, friends' from `copies`, and groups' as now.
     - **Removed in 4e:** the old `polls`, `poll_votes`, `events`, `event_answers`, `post_audience` and
       `events_elsewhere` for friends, and their routes.
     **4d progress (21 Nov, uncommitted):**
     - **Built:**
       - migration 0033 (`items.tally`, `audience`, `version`; `item_guests` with each invitation's delivery;
         `item_uninvited`; `copies.tally`, `list_n`, `list_head`);
       - `src/posts/itemkinds.js`: the poll and event rules, working an item out from its list (`workOut`), and how pages
         show them;
       - `records.js`: the `end` kind and `audienceOf`;
       - `lists.js`: `end` (owner only, once; no votes after);
       - `items.js`: new polls and events, guests checked against the signed fingerprint, votes, answers, `end`,
         event changes (moves at most every 5 minutes), invitations added and taken back;
       - `notes.js`: invitations only to guests, `change` notes (their copy follows; "Changed"/"Called off" for
         those who haven't said no), `gone` notes (taken back, or deleted: "Called off" if still to come);
       - `friendhost.js`: every route checks the caller may see the item;
       - the browser signs votes, answers, a poll's end, and every event form, after the site reads the form
         (`POST /_admin/events/read`);
       - pages: polls and events on signed cards, the guest list, the edit page, calendar files, the Events
         calendar and invitations, Notifications;
       - Download everything: signed polls' totals, and events' guests and answers.
     - **Also changed:**
       - **The owner's changes to their own items aren't held to the 20-entries cap** (their edits and comments
         are).
       - **A `since` pull never marks itself up to the current second,** so a change later that second isn't
         missed.
       - **Removing a friend** also forgets their invitations, answers, copies and notices, on both sides.
       - **A site keeps the signed names it learns from threads,** so a public poll's voters and an event's guests
         can be named.
       - **A form sent by script keeps the button pressed,** which an answer needs.
     - **Behaviour changes:**
       - polls are public;
       - everyone invited sees who can't go;
       - an answer given before an event moved says "(said before it changed)";
       - an event's words change only through its form;
       - answering again and again is held by the 20-entries cap, not the old answers allowance.
     - **Known, small:** a deleted event's id (a random fingerprint, nothing more) is in every friend's `since`
       answer, as any deleted post's is.
     - **Tests:**
       - `polls.mjs` and `events.mjs` friends' halves rewritten, and passing;
       - `lists.mjs` gains `end` and the owner's exemption from the cap.
   - **4e. Removing what's replaced:** the old tables and routes, and their tests.
     **4e in detail (21 Nov; Ste: old posts kept owner-only until migration; one commit):**
     - **Every call between friends is signed, and the per-friend keys go** (`their_key`, `key_hash`, every
       `/_peer` route):
       - making friends (friend links, asking, introductions): the asking site signs its call, and each site checks
         the other's identity at its own address (`/.well-known/afterwrd`), so nothing needs handing over;
       - removing a friend, introductions, friends' site checks (asked, token, soon, failed, checked);
       - friend pages of the shared Facebook archive (posts, albums, photos), as share.js decides, under `/_p/`.
     - **The afterwrd-1 paths for posts go:** the old feed, comments, votes, answers and notes between friends, the
       Outbox's old queues (`notes`, `invites`; groups' `member_notes` stay until step 6), `inbox`, `friend_posts`,
       `comments_elsewhere` and its versions, `refresh_queue`, and the owner's old routes for posts, comments, polls
       and events.
     - **Old posts written on afterwrd before signing** (with their comments, polls and events) stay in their tables,
       shown to the owner only, read-only, until migration (step 10) turns them into signed items. Friends stop
       seeing them. Nothing is deleted.
     - Groups keep their own keys until step 6.
     **4e progress (21 Nov, uncommitted):**
     - **Built:**
       - **Making friends is signed** (`connect.js`): the asking site learns the other's identity at its address first,
         then makes a signed call to the link's `accept` (or `/_connect/ask`) carrying its owner's signed profile; the
         receiver checks the call against the identity at the caller's own address (`calls.js siteCalling`), only once
         the link works or there's a reason to ask, and answers with its own signed profile. Names come from signed
         profiles, or, until the owner's browser has signed one, the name their site gives (as before). Nothing secret
         is handed over.
       - **Who's calling** (`calls.js friendCalling`): a stranger, an unsigned call and one signed by anyone but that
         friend all get the same 401 ("Not connected."), so nobody can learn who the owner is friends with or asked by;
         a friend not yet approved gets 403, except for `/_p/disconnect`.
       - **`src/friends/friendcalls.js`**: `/_p/disconnect`, `/_p/introduce`, the five check calls (Cloudflare only), and the
         shared Facebook archive (`/_p/posts`, `/_p/posts/<key>`, `/_p/albums`, `/_p/albums/<key>`, `/_p/photos/<hash>`).
         `peers.js` is gone; its helpers are `sites.js`.
       - **share.js** shows friends only Facebook's posts (if shared) and albums: never a post written before signing,
         nor photos that came with one.
       - **Removed:** `/_peer/*`, `/_feed/*`, `/_comments`, `/_admin/posts`, the old `/_admin/events/*` (only
         `/_admin/events/read` stays), `feed.js`, the Outbox's `notes`, `invites` and refresh queues, buzz.js's
         friend notes, the old event, poll and edit paths for friends and old posts.
       - **Old posts** (with their comments, polls and events) show to the owner only, read-only, saying "Only you can
         see this for now". Old events are on the calendar read-only. Notifications still list old comments here.
       - **Home's notices** come from `pullItems` (`noteAnswer`): a site that's away is noted and asked again in an
         hour, so Home never waits on it; one that says 401 (they removed you) has its posts forgotten at once; one
         that says 403 isn't missing, and Home says "Waiting for X to approve you as a friend" and asks it each time
         (`pullNew`) until it does.
       - **Migration 0034:** drops the old feed's triggers, `feed_changed` and `posts.changed_at`, `friend_posts`,
         `inbox`, friends' `events_elsewhere` rows, and rebuilds `connections` without `their_key`, `key_hash` and the
         old feed's columns (numbering carries on from the highest ever given). `comments_elsewhere` stays (the owner's
         own words).
       - **Adding photos to an album no longer makes a post** (Ste, 21 Nov): friends see them in the album; signed album
         photos are for later.
     - **Tests:** `feed.mjs` passes in full (187) with signed-call checks (unsigned, replayed, signed by the wrong site,
       old routes gone, old posts hidden); a `siteCall` helper signs calls as a site; `standin.mjs` gives stand-in
       servers a real identity (`checks.mjs`). `albums`, `checks`, `friendchecks`, `groups`, `selfhosted`,
       `notifications` (now a real friendship with signed events and mentions), `auto`, `comments`, `move`, `security`
       and `events` updated.
     - **Left for later:** `PROTOCOL.md` still describes protocol 1 throughout; it wants rewriting for protocol 2 as a
       step of its own. `events_elsewhere` keeps its friend columns (empty) until groups are signed (step 6).
   - **4f. Moving a site with its identity.**
     **4f in detail (21 Nov; Ste chose all four recommendations: posts move at the end of the 7 days, friends move too, the old site stays as a signpost, one commit):**
     - **What the code already gives us.** Everything signed names people by their person id, never an address:
       records' `author` and `host`, lists' running fingerprints (`headOf` has no key or address in it), `sent`,
       `copies`. Only three things hold an address or a key that changes: the identity document (`origin`,
       `hosting`, `passkeys`), friends' `connections.origin`, and the signed heads (receipts and checkpoints, signed
       by the old hosting key). So a move is one identity document plus re-signing heads, not a rewrite of the data.
     - **The flow (recommended):**
       1. **Make the new site** as today (Cloudflare or your own server), with a passkey, but **don't set up signing
          there**. Its recovery-code page gets "Moving here from another afterwrd site?", which goes to Bring
          everything over instead of making a new identity.
       2. **Ask to move, on the new site.** You type your old address. One prompt: the new site's passkey signs a
          **move request** (`{kind: "move", from, to, hosting, passkey}`: the new address, the new site's hosting key
          and this passkey's public key). You're sent to the old site with it.
       3. **Agree, on the old site.** It shows "Move to new.example? Your friends will be told now, and in 7 days your
          posts live there." The old site checks the new passkey really signed the request (so a dishonest new host
          can't slip in a key of its own), then one prompt with an old passkey signs the next identity document:
          the new address, the new hosting key, the new site's passkeys only, and the same recovery key (you keep
          your recovery code). It's a slow change: 7 days, cancellable from the old site with any old passkey or the
          code, as today.
       4. **Everyone hears at once,** so their 7 days start together: you're sent back to the new site carrying the
          signed chain, so its clock starts now too, and the old site sends the chain to every friend's site
          (`POST /_p/identity`, signed as today; their hourly pull also gets it). Old site's Home: "Moving to
          new.example on 28 Nov · Cancel". Friends see "Ann is moving to new.example". New site: "Waiting until 28
          Nov".
       5. **The old site carries on as normal for the 7 days.** Nothing is copied yet, so nothing written meanwhile
          is lost.
       6. **On the day,** the old site stops taking anything new (it couldn't anyway: its passkeys no longer sign)
          and says "Moved to new.example: Download everything, then bring it in there". Its pages tell visitors
          where you've gone, and `/.well-known/afterwrd` keeps answering with the chain, so a friend who was away
          can still find you. It stays until you delete it.
       7. **Bring everything over** on the new site takes the download, as now, plus:
          - the download's identity must be the one the new site is waiting for, and in effect;
          - **every list is checked** (`checkList`) against the identity as it was (the old hosting key), so a
            planted or edited download is refused; then the new site signs the end of each list, and its
            checkpoints, with its own hosting key;
          - your friends (`connections`: who, their identity, approved), what you've sent (`sent`, with its
            receipts) and the browser keys behind every record (`known_delegations`, and your own delegations'
            public halves) come too. Others' identities are learnt again here (first seen now), never copied with
            their times, so a download can't shorten anyone's 7 days.
       8. **Friends follow.** The new site calls each friend (`POST /_p/moved`, signed from the new address, with
          the chain). A friend's site checks that, by its own clock, your identity now says the new address, then
          switches your connection there. A friend whose site first heard late is asked again daily until its own 7
          days are up; its hourly pull switches it too.
     - **Fixes this needs elsewhere:**
       - `recordcheck.js`: a host's own removals and closings are checked against the hosting key **at the time**
         (`documentAt`), not today's, or every removal before a move turns into "failed".
       - `friendCalling`: a call from the new address before the friend's site has switched is "not yet", not
         "not connected".
       - The new site mustn't sign heads, take records or let browsers sign until the move is in effect there.
     - **Tests** (`move.mjs` rewritten, `MOVE_IDENTITY` on): the whole move with a friend following, posts and
       comments still checking at the new address; a cancel from the old site; a thief with an old passkey
       starting a move and the owner cancelling with the recovery code; a download with an edited list refused; a
       new host offering a passkey it made itself refused; a friend that first hears late waits its own 7 days.
     - **Not moving:** groups (still afterwrd 1 until step 6: you rejoin them), friends' posts on Home (pulled again)
       and notices.
     - **Choices for Ste:**
       1. **When the posts move:** at the end of the 7 days (recommended: the old site works normally meanwhile and
          nothing is lost) or at the start (the new site would hold them but couldn't do anything with them for 7
          days, and anything written meanwhile is left behind).
       2. **Friends move too** (recommended: since 4e friendships are identities with no passwords, so nothing
          secret moves, and nobody has to make friends again) or content only, as before.
       3. **The old site afterwards:** says where you've gone and keeps answering for your identity until you
          delete it (recommended), or tells you to delete it straight away.
       4. **One commit for all of 4f** (recommended, as 4d and 4e) or identity first, then content.
     **4f progress (21 Nov, committed 533ac86):**
     - **Migration 0035:** `own_identity` and `identities` gain `moving_to` / `moving_at` (kept in step with the chain:
       `keys.js appendDocument`, `identities.js learnIdentity`, using `identitychain.js moveOf`); a `move_in` table on the new
       site; and the owner's live browser keys copied into `known_delegations` (below).
     - **Old site** (`keys.js`): `change: "move"` checks the request C's passkey signed (`moveRequest`: from here, to a
       real address, C's passkey at C, under a day old, not this site's hosting key), then signs C's address, hosting
       key and passkey only, with the same recovery key. `GET /_admin/keys/move?move=…` is the "Move to …?" page
       (`views/pages.js moveOutPage`). Once in effect (`ownMove`): friends' calls get 410 `{moved}`, posting and
       identity changes get 410, it stops asking friends' sites, and Home says "You've moved to …" with Download
       everything.
     - **New site** (`movein.js`, `move.js`, `views/import.js`): Import → Move here asks for the old address (one
       prompt signs the request), sends the owner to the old site, then reads the old site's `/.well-known/afterwrd`
       itself (so its own 7 days start then): "Moving here on …", or "cancelled". The recovery-code page offers
       "Bring yourself over" instead; sign-in doesn't push a moving site to set up signing. Bring everything over
       takes a download with an identity only once it's in effect, and only that identity from that site; every list
       is checked (`verifyLists`, 20 a request, `checkList` against the identity as it was, with an end signed by C's
       own key over the download's length and running fingerprint), each post's row is worked out again from its list
       (`items.js itemFromList`, split out of `refreshItem`), checkpoints are signed by C, `sent` rows must be the
       owner's records they claim, friends come approved, and others' identities are learnt again (first seen now).
       One SQL guard makes the whole batch fail if any list wasn't checked as it now is. Then one prompt lets this
       browser sign (`POST /_admin/keys/browser/start|finish`, new: as at sign-in).
     - **Friends** (`calls.js`, `friendcopies.js`, `friendhost.js`): `/_p/items` says how long the owner's identity is,
       so a friend's site with a shorter copy reads it again (that's how they hear within the hour). Once a move is in
       effect by their own clock, a friend's site switches the connection (`switchConnection`: forgets its copies and
       pulls again from the new site), at its next pull, on a 410 from the old site, or when the new site calls first.
       Before then, a call from the new address gets 409 "not yet"; so does a new site that's still waiting for its
       download. 409 and 410 never count as a friend gone. Friends' Home: "Ann is moving to … on …".
     - **Fixes found on the way:**
       - **The owner's browser keys were lost on signing out** (or after 30 days), so friends could no longer check
         what that browser had signed: posts and comments turned "failed". Now every delegation is also kept in
         `known_delegations` for good (`keys.js rememberOwn`), passed on with what it signed, and never used to take
         anything new (`items.js lookupsFor` skips the owner's there).
       - **Added passkeys count from when the document before them did** (`identitychain.js`): a reader who learnt an
         identity late (a new friend, a site taking a move) refused older comments from the owner's second device.
       - **A passkey that signs now vouches for any time** (`checkDelegation`), and a host's removals check against
         the hosting key now or then (`recordcheck.js`): readers who heard of a move a little later than others would
         otherwise refuse what the new site took in between.
     - **Tests:** `move.mjs` rewritten (63+ checks): ask, forged requests, agree, cancel, ask again, too early, Bob's
       site hearing and saying so, 409 before the 7 days, A's signpost, Bob following, tampered downloads (another
       version, no photos, a friend's address, the site's keys, a future date, a made-up `sent`, a re-timed list, a
       list claiming more), the move itself (same chain, lists, posts, photos, friends), Bob reading and commenting at
       C, Ann posting from C. Local test sites can shorten the 7 days (`TEST_SLOW_SECONDS`, only with
       `ALLOW_LOCAL_SITES`; run.sh sets 90 s for this suite).
     - **Not done:** a thief starting a move and the owner cancelling with the recovery code is covered by the general
       cancel rules (`admin.mjs`), not a move test of its own. A friend's site that was away for the whole 7 days
       hears from the old site's 410 and then waits its own 7 days; meanwhile the new site takes its 401s as "not yet"
       for a fortnight after moving in, rather than "said no". Groups don't move (step 6).
   Groups (step 6) and background checks (step 7) come after, as planned.
5. **Notes and the Outbox:** fat notes, mention receipts, one row per note, retries for about two days.
   Fat notes, one Outbox row per note and the retries were built in 4c. **Step 5 in detail (21 Nov; built, choices for
   Ste to check):** the mention receipt (decision 18).
   - **Sending** (`src/copies/receipts.js`): when a comment of the owner's on a friend's post is taken and mentions people other
     than the host, the Outbox sends each of them a `receipt` note (`POST /_p/mention`, signed with this site's hosting
     key) at the address this site knows for them, retried for about two days. It carries the comment as signed, the
     host's receipt, the delegation behind it, the writer's identity and signed name, and, for a photo, which post and
     where. The writer and the person mentioned needn't be friends. A receipt goes to people, so the Outbox's
     `fat_notes` row lists identities and a retry names one by its place.
   - **Receiving:** taken only if the host is a friend here and the comment mentions the owner; anything else (a
     stranger's post, unsigned, not signed by the writer's own site, a receipt the host's key didn't sign) gets the same
     quiet 202, and nothing is fetched until the host check passes, so nobody learns who the owner is friends with.
     Then the mention is kept (one notice per record, so it counts once whichever of the host's note and the receipt
     comes first), and the host's thread is read and checked: the comment must be where the receipt says, with the
     same running fingerprint. If it is, `ok`. If not, a notice: "Ann's site isn't showing you a comment by Bob that
     mentions you … you may be shown a different conversation from the one Bob saw. It's worth asking Ann." A host
     that can't be asked is asked again after its next pull, for two days (`mention_receipts`, migration 0036).
   - **Not in step 5:** per-key mention caps (step 8). Receipts for mentions in edits (only comments carry them).
   - **Tests:** `mentions.mjs` (62): both of Bob's mentions of Cat check; Bob's receipt alone tells Cat; a receipt for
     a version Ann's site doesn't show Cat makes the notice, on Notifications; receipts about a stranger's post or
     unsigned are ignored.
6. **Groups:** posts and members lists, approval, roles and `role_at`, closing and its 30 days.
   **Step 6 plan (21 Nov; Ste chose all four recommendations: owned by its creator, old groups kept for migration, admins approve every join, one commit per sub-step):**
   - **Today (afterwrd 1):** each group is its own Worker (in the creator's Cloudflare account, or on their server)
     running afterwrd with `GROUP_KEY`. Members' sites call it with per-member bearer keys and it calls them back the
     same way; posts, comments, photos, polls, events (repeating ones too, with skipped dates), answers, edits, @here
     and mentions live in its own `group_*` tables; members' sites keep `group_mine` (their own words), `group_inbox`,
     `group_plans` and `events_elsewhere`. About 2,500 lines (`groups.js`, `membership.js`, `groupsites.js`,
     `views/groups.js`), capped at 40 members.
   - **Where it goes (the design, sections 2 and 6):** the group's Worker stays a site of its own (made as today), with
     a hosting key and an identity. Members call it with signed calls, as friends do. Its members list is a signed
     list (`join` by the member, `approve`, `role` with `role_at`, `leave`, `remove`, `close`), so nobody is a member
     without their own signature and readers can check who's in. Each post is an item the group hosts, written by a
     member, with its own list (comments, votes, answers, edits, deletes, an admin's `remove`), exactly as a friend's
     post; the group's posts are a list too. Members pull (`since`) hourly and on opening; nothing is pushed for new
     posts; replies, mentions (with receipts) and @here are fat notes. Up to 1,000 members.
   - **Sub-steps** (each tested before the next):
     - **6a. The group's identity and calls:** its identity document and `/.well-known/afterwrd`; making a group ends
       with the creator's passkey signing it; signed calls both ways; members tied to the group by identity.
     - **6b. Members:** the members list and its records; invite links (a one-time code; each use a request, as now);
       requests, approving, declining, admins (`role`, `role_at`), removing, leaving; the cap of 1,000.
     - **6c. Posts:** group posts as items (words, photos copied to the group as now, polls, single events), comments,
       edits, deletes, admins' removals; members' copies (the newest 50) and pages; reply and mention notes, mention
       receipts, @here (one a day reaches the phone).
     - **6d. Repeating events:** a list per date (named by its original start), answers and `calloff` per date; the
       calendar.
     - **6e. Closing and clearing out:** closing (30 days of answering, members' sites marking what they sent "group
       closed"), then every `/_group`, `/_member` and per-member key, `group_*` table and Outbox `member_notes` queue
       goes; the groups halves of `groups`, `polls`, `mentions`, `events` and `selfhosted` rewritten.
       **Ste, 21 Nov:** as 4e did for old posts, afterwrd 1 groups' tables are **kept, read-only**, until migration
       (step 10): the old routes and per-member keys go, the data doesn't.
   - **Choices for Ste:**
     1. **The group's identity.** Recommended: a group identity document **owned by its creator's identity**: the
        creator's passkey signs it and any change to it (a new hosting key, moving, closing), under the same 7-day
        rules. Alternative: an identity that's only its hosting key, which can never move or change key.
     2. **Groups made on afterwrd 1.** Recommended: as 4e did for old posts, their data stays untouched in their
        Workers for migration (step 10), and each member keeps their own old posts and comments there read-only;
        the group itself is made again on afterwrd 2. Alternative: migrate old groups as part of step 6.
     3. **Joining by link.** Recommended: as now, each use of a link is a request an admin approves. Alternative: also
        let an admin make a link anyone may join with (the group's key signs the `approve`).
     4. **Commits.** Recommended: one per sub-step (6a to 6e), the groups suites failing in between as feed did in
        4a. Alternative: all of step 6 in one commit.
   **6a progress (21 Nov, committed 57c44e7):**
   - **Group identity documents** (`identitychain.js`): `owner` (a person id), no passkeys, no recovery key; signed by the
     owner's passkeys (as their identity had them when the reader first saw the document, or has them now) or their
     recovery key; the owner never changes; moving, closing and new hosting keys follow a person's rules. Readers read a
     group's chain with its owner's beside it (`readIdentity`'s `owner`; `identities.js readChain`, which looks the
     owner up), and learn the owner first (`learnIdentity`'s `owner`). A group's `/.well-known/afterwrd` gives
     `{chain, owner}`.
   - **Making a group** (`groupidentity.js`): after claiming, the page asks for one passkey prompt
     (`/_groups/<id>/identity/start|finish`): the owner's site builds the first document from the group's address and
     the hosting key its `/_group/ping` now gives, and sends it, signed, with the owner's chain, to `/_group/identity`
     (the owner's key, once). The group's site checks the owner's identity names the site that owns it, and keeps it
     as its own; the owner's site ties the group to it (`groups.identity`, migration 0037).
   - **Not yet:** other members are tied to the group when they join (6b), which is also when calls switch to signed.
     Groups made before this have no identity, and stay as they are.
   - **Tests:** 8 unit checks in `keys.mjs` (owner's passkey; not without the owner, nor another owner or another's
     passkey; no passkeys of its own; moving waits 7 days; a new hosting key at once; the owner can't change; the
     recovery code); `groups.mjs` checks Ann's site signs and ties the group, and the group publishes both chains.
   **6b progress (21 Nov, committed 287a6f4):**
   - **The members list** (`src/groupsite/memberrules.js`, `MemberRules`, the same rules for the group taking and readers checking):
     a list hosted by the group, its id the group's own. `join` (by the joiner, with their name signed in its content),
     `approve` and `remove` (by an admin, with `role_at`; removing an admin is the owner's), `role` (by the owner:
     admin or member), `leave` (by the member, or someone waiting taking back their request), `close` (the owner; 6e).
     The owner is in by the group's identity and never joins. An admin can't act on what they saw before their role
     changed. These kinds are refused anywhere but a members list. Its first entry may say it saw nothing
     (`lists.js order`).
   - **The group's site** (`groupmembers.js`): a group with an identity takes a join through an invite link in a call
     signed by the joiner's site (the link counted first, so a stranger can't make it fetch anything), and members'
     decisions and leaving at `POST /_group/records`; it recognises members by signed calls from the address they
     joined from (`signedMember`), calls them back signed (`callMember`, the Outbox's member notes too), and gives the
     list as signed with `GET /_group/members`. `group_members` is worked out from the list (its key columns hold
     placeholders until 6e; migration 0038 adds `identity` and `join_fp`).
   - **Members' sites** (`groupjoin.js`, `ui/groupsign.js`): Ask to join, Let in, Decline, Make admin, Stop being
     admin, Remove and Leave are buttons that sign the record in the browser; the site first says where the list is up
     to (from the list as it has checked it; for a join, from the link; for someone waiting, from their join's receipt),
     then passes it on and keeps it in `sent` with the group's receipt. A group calls `/_member/…` signed
     (`signedGroup`). Calls to the group are signed for a group with an identity (`groupjoin.js callGroup`).
   - **Groups without an identity** carry on with their keys until 6e. Posts, comments and events in a signed group
     still go through the old routes (now with signed calls) until 6c.
   - **Tests:** 13 unit checks in `lists.mjs` (joining, waiting, letting in, admins, `role_at` after a role is taken
     back, leaving, the owner); `groups.mjs` passes with every join, approval, role, leave and removal signed, and its
     calls as sites signed rather than keyed, with checks that the list holds them.
   **6c in detail (21 Nov; Ste chose: the group's signed posts list waits for step 7; admins keep calling off anyone's
   event, with `calloff`):** group posts as items the group hosts, exactly as a friend's post is hosted by their
   site (4a–4d, step 5), for groups with an identity. Groups without one carry on as they are until 6e.
   - **The group's site** (group mode) answers the same `/_p/` calls a person's site does, to signed calls from members
     who are in (`signedMember`, let in):
     - `POST /_p/items` `{sent, photos, links}`: a member's new post, its photos signed first as items (as 4a), with
       signed links to the files on the member's site, which the group copies, as now. Today's limits stay: posts and
       photos per member per day, photos per post, and the group's room for photos. The post's audience is the group.
     - `GET /_p/items?since=<t>` and `?before=<time>`: posts, as `/_p/items` on a person's site gives them (record,
       words now, photos with day-long links for that member, totals, where the list is up to, delegations).
     - `GET /_p/items/<id>`: a post's whole list, with the identities, delegations and signed names of everyone in it,
       and, for each admin who removed something, the owner's signed `role` record making them admin and their `join`.
     - `POST /_p/records`: a member's own comment, edit, delete, vote, answer, `end`, `change`, or an admin's `remove`.
     - Lists on a group's site follow `GroupRules`: as an item's, plus a `remove` by an admin (carrying `role_at`,
       refused if their role has changed since, as on the members list) or by the group's owner. A `remove` of a whole
       post tombstones it, as its writer's `delete` does.
   - **Notes from the group** (fat notes, the Outbox, signed by the group): a comment goes to the post's writer, those
     who've commented and those it mentions; a new post that mentions people goes to them; **@here** goes to every
     member (its writer must be allowed, within today's limits; **each member's site lets one @here a day per group
     reach the phone**); an event's change or calling-off goes to those going or who might. Members' sites take notes
     from groups at `POST /_p/notes` (`signedGroup`), checked exactly as friends' are.
   - **Mentions:** members only (the group checks against its members list); the writer's own site sends mention
     receipts as step 5 does, so a mentioned member hears even if the group doesn't tell them.
   - **Polls are public** in groups too (decision 10): every member sees who chose what. Today only the asker does.
   - **Events (single dates):** as 4d, for every member: answers by members, the writer's `change` moves or calls it
     off, and an **admin may call off anyone's event** with a new `calloff` kind (as now). 6d adds repeating events.
   - **Members' sites:**
     - `copies` hold the group's newest 50 posts (and events still to come), keyed by the group (`copies` rebuilt with
       `group_id`; `connection_id` may be empty). Pulled with `since` hourly in the background, and while the group's
       page opens (skipped if asked in the last minute). Older pages are read with `before`, checked, not kept.
     - A post opened reads its list from the group and checks it with the group's hosting key, as a friend's thread;
       removals by admins show as "removed by Cat, an admin" (or "by the group's owner, Ann").
     - Posting, commenting, editing, deleting, voting, answering and admins' removals are signed in the browser and
       passed on by the member's site, kept in `sent` with the group's receipt. `group_mine` isn't used for signed
       groups: the signatures do what it did.
     - Notifications come from `notices` (comments on your posts, replies, mentions, @here, events changed or off), and
       the live bar counts them as for friends. The Events calendar reads group events from `copies`, with your answers
       from `sent`; `events_elsewhere` isn't used for signed groups.
     - Download everything: your posts and comments in groups from `sent`, as for friends.
   - **Not in 6c:** repeating events (6d); closing, removing keys and the old routes and tables (6e); background checks
     of what you sent (step 7); per-key allowances (step 8).
   - **Tests:** `groups.mjs` rewritten for signed posts, comments, photos, edits, deletes, admins' removals, polls,
     events, notes and @here, with a group that forges, drops or rewords a member's words caught; the groups halves of
     `polls`, `mentions` and `events` move with it (some may wait for 6d/6e).
   **6c progress (21 Nov, committed 3bc98c5; full suite green). Then 88c6a5c:** Home calls `pullGroups` in the
   background; signed group posts and comments are in `groups-elsewhere.json`; a photo in a group post can't be
   deleted or removed on its own (groups, feed, move and core green).
   - **Built:**
     - migration 0039: `copies`, `notices` and `mention_receipts` made again with `group_id` beside `connection_id`
       (either may be empty); `groups.items_since`, `items_checked_at`;
     - `records.js`: the `calloff` kind (about the event, with `role_at`);
     - `lists.js`: `GroupRules` (a post in a group: `remove` and `calloff` by the group's admins at `role_at`, or its
       owner, never by the post's writer; an admin can't take down the owner's; not held to the 20-entries cap), and
       Rules' `actTrouble`/`uncapped` hooks; `listhost.js` takes `group`, and a `remove` of a whole post tombstones it;
     - `src/groupsite/groupposts.js` (the group's site): `/_p/items` new posts (photos as items, copied from the member's site by
       signed links, today's limits), `since`, `before`, `id`; `/_p/items/<id>` with the owner's signed `role` records
       for admins who removed or called off; `/_p/records`; notes (comment, mention, @here, change, calloff, gone)
       through the Outbox to members (`groupNoteFor`, `callMember`), with members' names as its list has them;
     - `src/groups/groupcopies.js` (members' sites): pulling (`pullGroup`, kept to the newest 50 plus events to come and what
       the owner's acted on in 30 days), pages, threads checked with `GroupRules`, posting (`postSigned`), passing on
       records (`relayToGroup`), receiving the group's notes (`receiveGroupNote`);
     - pages: `groupItemCard` (Edit and Delete on your own, Remove for admins and the owner, signed), the post page, the
       photo page, changing an event, the group's calendar and Events from copies, Notifications (group notices);
     - the composer and signed forms sign for a group (`data-host`, `data-sign-group`, `data-sign-to`); an admin's
       remove or calloff asks the owner's site for `role_at` first (`/_groups/<id>/point`);
     - mention receipts (step 5) work in groups: the writer's site sends the group's receipt to whoever's mentioned.
   - **Found while building, and fixed:** a group isn't the writer, so the words, photos and event it sends with a
     post (`since`) are its say-so. Each post now comes with its writer's signed edits and changes and any `calloff`,
     and members' sites work the post out from those (`friendcopies.js signedNow`), so a group can't reword a post on
     everyone's group page until its thread is opened.
   - **Behaviour changes:** polls in groups are public; @here is for new posts only (not comments); an event's writer
     isn't marked going when they add it; comments are behind the button, as everywhere; old unsigned routes answer 410
     for a group with an identity.
   - **Tests:** `groups.mjs` rewritten for signed posts and passing: posting, photos, edits, comments and who's told,
     the live bar, a group that rewords, drops or invents words caught, signed calls only, admins' and the owner's
     removals named, events (adding, answering, changing, calling off by the owner), polls, mentions with receipts,
     @here.
   **6d in detail (21 Nov): repeating events in signed groups,** as afterwrd 1 has them (every week or two, every
   month on a date or weekday, up to a year, at most 60 dates; groups only), on the 4d/6c model:
   - **The event:** its content's `event` carries `rrule` (calendar.js's strict subset, checked as the form makes it:
     `cleanEvent(e, {repeats})`, groups only). The writer's `change` can change the pattern, as any detail; its first
     date can't be moved to one already over.
   - **A list per date:** each date is named by its day where it's held (`YYYY-MM-DD`, as afterwrd 1 and iCalendar's
     RECURRENCE-ID name it), so answers stay with their date when the time of day or place changes. A record for one
     date carries `date` (only `answer` and `calloff` may) and lives in the list `<event>/<date>`, which the group's
     site makes when the first record for that date arrives. Its first entry saw nothing (as a members list's).
     Each person's 20-entry cap is per date, so a year of weekly answers never fills the event's own list.
   - **Answers** name the event's version, as now, and only for a date the pattern has, not over, not called off.
     An answer with no date on a repeating event, or a date on one that doesn't repeat, is refused.
   - **Calling off one date** is a `calloff` with `date`, about the event, in that date's list: by the event's writer,
     an admin (with `role_at`) or the group's owner; once per date; at most 10 dates of an event a day (each tells
     those going that day, as now). Calling off the whole event is as in 6c.
   - **The group's site** keeps each date's totals in the post's `tally.dates` (answers, where its list is up to,
     called off by whom), worked out again from that date's list after each record, and sends them with the post as
     its word, as for single events; and it sends every date's `calloff` with the post's signed records, so members'
     sites work out which dates are off from signatures, not the group's say-so. `GET /_p/items/<id>/dates/<date>`
     gives a date's whole list. Notes: a date called off goes to those going or who might that date; a change goes to
     those going or who might on any date still to come.
   - **Members' sites:** the post shows its next date (answer buttons signed for that date), and its own page every date
     still to come, each with its answers and, for whoever may, calling that date off. Opening the post (or
     `?date=`) also reads that date's list from the group and checks it, and its answers are counted from what's
     signed. `sent.item` is the list a record is on, so a date's `prev` is the owner's own newest record on that date.
     The group's calendar and Events show each date on its own; the calendar file lists the dates called off.
   - **Not in 6d:** repeating events for friends (only groups, as now); taking back an answer (answer "no").
   - **Tests:** `groups.mjs`: adding a weekly event; answers to different dates kept apart; an answer to a date the
     pattern doesn't have, an undated answer and one to a called-off date refused; calling off one date tells only those
     going that day; changing the time keeps answers with their date; a group that invents an answer to a date is
     caught; Events and the group's calendar show each date.
   **6d progress (21 Nov, built, not committed):**
   - **Built:** `records.js` `date` (answer and calloff only); `lists.js` `dateList`, `listOf`, `parseListId`, Rules on
     a date's list (only answers and one calloff; its writer, admins or the owner call it off; an admin can't call off
     a date of the owner's event); `listhost.js` starts a date's list with its first record (the event's writer as its
     owner) and `tombstoneDates` when the event goes; `calendar.js cleanEvent(e, {repeats})`; `itemkinds.js`
     `dateTally`, date calloffs into `skipped`, `eventShown` with `dates`; `items.js kindPlan` (dated answers and
     calloffs, 10 dates a day, can't start or stop repeating, first date not into the past) and `refreshDate`;
     `groupposts.js` (`/_p/items/<id>/dates/<date>`, dated records, date calloffs sent with each post, notes to those
     going that day); members' side (`friendcopies.js` keeps `rrule`, `skipped` and `tally.dates`; `groupcopies.js`
     `groupDate`, notes for a called-off date, change notes for repeating events, per-date signing points); pages
     (`repeatingSigned`, the signed composer and change form, Events and Notifications per date).
   - **Behaviour changes:** a repeating event can't stop repeating, nor a one-off start (call it off and add another);
     changing only the pattern doesn't mark answers "said before it changed" (a date it still has keeps its time and
     place); answers to dates the pattern no longer has stay in their lists, not shown (afterwrd 1 deleted them).
   - **Tests:** `groups.mjs` (all passing): the list per date, answers kept apart, refused answers and calloffs, Bob
     (admin) and Cat (writer) calling dates off, only those going told, Notifications, the change, a made-up answer
     caught, Events, the group's calendar, the calendar file, deleting.
   **6e in detail (21 Nov; Ste chose: the 30-day close, old groups show members only their own words, and the cap rises
   to 1,000 members in 6e):**
   - **Where keys are still used by signed groups (survey):** claiming a group (`/_group/claim` with a
     `/_member/hello` proof, and the owner's key kept both ends); the identity step (`/_group/identity` knows the owner
     by that key); deleting (`/_group/admin/close` rounds keyed by the owner's key); farewells on deleting, sent keyed
     with an empty key, so signed members are never told. And holes a signed group can still reach: `/_group/leave`,
     `/_group/admin/members/<id>/…` (bypassing the signed list), `/_member/notify` taking a signed group's note.
   - **Making a group:** claiming becomes a signed call from the owner's site (the setup code still says it's theirs
     to claim); the group's site keeps who claimed it (their site and person) and takes the identity step only from a
     signed call from there. No key either end.
   - **Closing:** the owner's passkey signs `close` on the members list (memberrules.js already has the kind). The group
     tells every member at once (a signed note; anyone missed sees it at their next pull). For 30 days it answers
     read-only: its members list, posts and threads, and members' deletes of their own records; nothing new. Members'
     sites show "closed by Ann; goes on <date>", keep their copies until then, then mark everything they sent there
     "group closed" and stop asking. After the 30 days the group's site empties itself; the owner's site deletes its
     Worker (on Cloudflare, on its own; self-hosted, the command, as now).
   - **Clearing out:** every `/_group/*` and `/_member/*` route only unsigned groups use, the keyed `/_join` branch,
     bearer keys both ends (`memberFrom`, `/_member/hello`, `their_key`/`key_hash` dropped by making `group_members`
     and `groups` again), the Outbox's `member_notes` queue and `buzz.js`'s note senders and receivers, `answer_log`,
     the unsigned pages and loaders (`loadGroup`, `loadEvents`, `loadGroupPost`, `keepPlans`, `markMine`'s callers,
     `groupEventBlock`, `repeatingBlock`), and the old routes in `pages/routes.js`.
   - **Groups made on afterwrd 1 (Ste, 21 Nov: kept, read-only):** the group's Worker keeps its `group_*` tables
     untouched for migration (step 10); members' sites stop calling it, and each member sees it on Groups as "from
     before signing" with their own posts and comments there (`group_mine`), read-only, as 4e does for old posts.
     `group_inbox` and the group rows of `events_elsewhere` go (copies of others' words, not the member's own).
   - **The cap:** signed groups take up to 1,000 members (was 40), ahead of step 9's scale run.
   - **Tests:** the group halves of `events`, `polls`, `mentions` and `screenshots` rewritten for signed groups (much
     of each is already in `groups.mjs`); `groups.mjs` gains closing; `selfhosted.mjs` claims and closes signed.
   **6e progress (21 Nov, built, not committed):**
   - **Built:** migration 0040 (`groups` and `group_members` made again without keys; `groups.setup`, `closed_at`,
     `closed_by`; `group_inbox`, `answer_log`, `events_elsewhere` and old groups' count triggers gone); `groups.js`
     rewritten signed-only (claim and identity by signed calls, closing, `groupGone` emptying a group 30 days on,
     `POST /_group/admin/end`, cap 1,000, `TEST_CLOSE_SECONDS`); `groupmembers.js` takes `close`; `groupposts.js`
     read-only once closed, and a `closed` note to members; `membership.js` rewritten (signed calls only, old groups'
     own words read-only, `/forget`); `groupsites.js` deletes a site only once gone; `groupcopies.js` takes the closed
     note and stops pulling gone groups; the Outbox's `member_notes`, `buzz.js`'s old notes, group edits and answer
     limits, and old parsers removed; pages for old, closed and gone groups.
   - **Found and fixed:** removing someone from a group emptied their `join` from the members list (listhost.js treated
     it as a removed comment), so after any removal nobody could check the list again. Joins now stay; unit test in
     `lists.mjs`.
   - **Behaviour changes:** deleting is now closing, then deleting the site once gone; an old (afterwrd 1) group can't
     be deleted until migration; a member can't leave a closed group (it goes anyway); signed answers and votes stay
     when someone leaves; a comment mentioning someone outside the group is refused, not trimmed; no per-pair mention
     limit in groups (per-key caps are step 8).
   - **Left for later:** the scale harness (`test/scale/drive.mjs`) still makes old groups: rewrite with step 9's run.
     A claimed group whose identity step failed looks like an old one (no "finish setting up" for it yet).
7. **Background checks, notices, names and blocking.**
   **7 in detail (21 Nov; Ste chose: notices split between Notifications and Home, blocked people's entries as one folded
   line, friends marked in groups and strangers on friends' posts, and ONE commit for all of step 7).** Three parts, each as the threat model has it
   (T1, T6, T22). What's there today: a thread opened already shows comments deleted, removed or left out, and "Ann's
   site has changed this conversation" (friendcopies.js, lists.js `checkList`). There's nothing that checks what you
   sent once it's gone, no blocking, and threads name everyone by their own signed name (a friend's approved name only
   for the host). Note: `/_p/check-*` and `/_p/checked` are already the *site code* checks (checks.js), so this step's
   call is `POST /_p/records/check`, to keep the two apart.
   - **7a. Checking what you sent.**
     - **`sent` gains** where each record is (`n`, from its receipt), what became of it (`state`: there, deleted,
       removed, missing, gone, waiting), who removed it, and `next_at`. Migration 0041.
     - **The schedule:** daily for its first week, weekly until three months, then monthly for as long as you're
       friends or a member. It stops once a record's delete is confirmed, when its post is deleted by its owner (state
       "gone", no notice), or when you end the friendship or leave the group (the host won't answer you then).
     - **When it runs:** in the background from Home, as pulls do, at most once an hour, up to 10 sites a visit, one
       call each (up to 200 records); the rest at the next visit. Self-hosted sites have no daily run (app.js `daily`
       skips them), so Home is the one place that works everywhere. A site nobody visits isn't checked, and nobody's
       there to tell anyway.
     - **The host** (a friend's site, or a group's) answers each `{list, n, fp}` from one page row: there; deleted or
       removed, **with the signed marker**, so your site checks who did it (a host can't pin a removal on an admin who
       didn't); the post deleted; or missing. To find a marker from the same row, an emptied entry keeps the marker's
       fingerprint (`by`: a small change in listhost.js). Only about the caller's own records.
     - **Opening a thread** compares it with `sent` for that post too, at no cost.
     - **Notices:** "Ann removed your comment on her post"; "Cat, an admin, removed your post in Walkers"; "Your comment
       on Ann's post is missing: her site left it out"; "Ann's site hasn't accepted your delete".
     - **A delete or leave that doesn't go through** is kept (no receipt) and sent again at each round for 30 days, with
       a box on Home until it goes through: "Ann's site still has your comment. We'll keep asking." Today it's just an
       error page and then forgotten.
     - **"Signed as you, not by you" (T6).** Each host keeps an index of records by author (`authored`: +1 row written
       per record taken). `GET /_p/items?since` (friends and groups) also lists the fingerprints of the caller's own
       records taken since then. Your site compares them with `sent`; anything it never sent becomes a Home notice:
       "Something signed as you appeared on Ann's post. Your site didn't send it", linking to it and to Your devices.
       Also caught when a thread is opened.
   - **7b. Names (T1, decision 19).** All worked out on your own site from `connections` and `identities`, no calls.
     - **A friend is shown by the name you approved,** everywhere: threads, voters, guests, group members, notices. If
       their signed name changes: "Bob (now calling themselves Robert)", and on Friends a "Call them Robert" button.
     - **Look-alikes:** names are compared after folding case, accents, spaces and punctuation, and common look-alike
       letters (Cyrillic and Greek ones that look Latin, 0/o, 1/l/I), with a small table in the code rather than
       Unicode's full list (about 100 KB). Someone who isn't your friend but whose name folds to a friend's is shown
       "not your friend Bob". In a group, also against its owner and admins: "not Ann, the group's owner".
     - **People you don't know:** on a friend's post, "Cat · friend of Ann". In groups, see question 3.
     - **Counts split:** "12 votes, 4 from people you know" (you and your friends); "8 going, 3 you know". Friends'
       posts and groups alike.
   - **7c. Blocking (T22, decision 20).** A `blocks` table (person, name, when). Block from the name's menu on a
     comment, a group's members list or a friend ask; unblock from Friends → Blocked.
     - **What it does:** their notes, replies, mentions and @here are dropped; their friend asks and introductions of
       them are dropped quietly (they see it waiting, as a decline); on your own posts their records are refused with
       the usual "didn't take". Their comments and group posts are folded away (question 2). Polls and events still
       count them (the count is what's signed) without naming them: "and 1 person you've blocked". They aren't told.
     - **Blocking a friend ends the friendship first.** They're told it ended, as now, not why. Unblocking doesn't bring
       the friendship back.
     - **It's yours, not the group's:** blocking a member of a group you own hides them from you only. Remove is for
       the group.
     - By key, so it survives them moving site; a brand-new identity isn't blocked (nothing can do that).
   - **Tests:** a short-schedule knob (`TEST_SENT_SECONDS`) as for closing groups. `feed.mjs`: a friend's site that
     removes, drops, or won't accept a delete, each told; the retry going through; a record forged with your key told.
     `groups.mjs`: an admin's removal named from its marker; a group that claims an admin removed something they
     didn't, caught. New `blocking.mjs`: notes, mentions, asks dropped; folded comments; counts; blocking a friend.
     Names in `feed.mjs` and `groups.mjs`: renames, look-alikes, "friend of Ann", split counts.
   - **Questions for Ste:**
     1. **Where the check notices go.** Recommended: removals and missing in Notifications (quiet, as the calm
        principle wants); an unaccepted delete or leave, and "signed as you", in a box on Home until sorted. Or: all on
        Home; or all in Notifications.
     2. **A blocked person's comments in threads.** Recommended: one line, "Hidden: someone you've blocked", so replies
        to them still make sense, with no way to open it (unblock to see). Or: gone without a trace.
     3. **Strangers in groups.** The threat model says mark "not a friend of yours" in threads, member lists and poll
        results. In a group of 1,000 that's nearly everyone. Recommended: in groups, mark your friends instead ("your
        friend"), with look-alikes flagged; on friends' posts, mark strangers ("friend of Ann"). Or: mark strangers
        everywhere.
     4. **Commits.** Recommended: three, 7a, 7b, 7c, each after the full suite is green. Or one for all of step 7.
   **7 progress (21 Nov, building, not committed):**
   - **7a built:** migration 0041 (`sent` gains `state`, `removed_by`, `next_at`, `checked_at`; `authored`, the host's
     index of others' records by fingerprint and writer; `notices.about`, `dismissed_at`; `blocks`); `src/friends/sentchecks.js`
     (keeping what's sent, the host's `POST /_p/records/check` answer, `mine` in pulls, the round from Home, resending
     deletes and leaves, comparing threads and pulls with `sent`, Home's box); `listhost.js` indexes each record taken
     (not the owner's own), keeps the marker's fingerprint on an emptied entry, and forgets whose it was; moves rebuild
     the index (`movein.js`).
   - **Changed from the plan:** points are `{fp, list}`, not `{list, n, fp}`: the host finds the number from its index,
     so a record whose send timed out (no receipt) can be checked too. A record sent with no answer is kept as "unsure"
     (so it's never mistaken for one signed elsewhere) and dropped quietly if the host never took it; one plainly
     refused isn't kept (the owner was told), except a delete or leave, which waits to be sent again. A host on Home's
     own posts can't yet remove friends' comments from the page (only groups have Remove); the tests sign one.
   - **7b built:** `src/signed/names.js` (`fold`: case, accents, spaces, signs and a short table of look-alike letters;
     `peopleShown`: friends by their approved name, "now calling themselves …", "friend of Ann" on friends' posts, "your
     friend" in groups, "not your friend Bob" and "not Ann, the group's owner" / "an admin"; `friendsAmong`). Threads,
     group members, poll and event counts ("2 people answered, 1 you know"; "8 going (3 you know)"). A friend's signed
     name now comes with each pull (`profile` in `/_p/items?since`), and their page offers "Call them …".
   - **7c built:** `src/friends/blocks.js` (block by key, from a comment's menu, a group's members, or a friend request on Home
     and Friends; Friends → Blocked to unblock). Dropped: notes, replies, mentions, @here, mention receipts, asks (as if
     declined), introductions of them; their records on the owner's posts refused ("That wasn't taken."); comments and
     group posts folded ("Hidden: someone you've blocked"); polls and events count them as "someone you've blocked".
     Blocking a friend removes the friendship (they're told it ended); blocking someone asking drops the request
     without a word.
   - **Cost note:** look-alikes need every friend's name, so a thread with strangers in it reads one row per friend (up
     to 1,000). Fine within the free plan; a folded-name column on `connections` would cut it if the scale run says so.
   - **Tests:** `feed.mjs` (7a: removal told from the signed marker, a dropped comment found missing, a delete that
     couldn't be sent kept, shown on Home and sent again, a comment signed with Ann's key but sent around her site found
     at the next pull and shown on Home until cleared); `groups.mjs` (friends marked, split poll counts, a look-alike
     flagged, a rename and "Call them …", blocking a member: posts and comments folded, his comment not told, polls
     counting him unnamed, unblocking); `lists.mjs` (folding names). Not tested end to end: a host sending a forged
     removal marker (the writer's check of it is the same `checkRecord` every thread uses).
8. **Limits:** serving allowances, caps, the creator warning.
   **8 in detail (21 Nov; Ste chose all four recommendations: 2,000 calls and 50,000 rows a caller a day, the reader told
   on the thread, the busy warning for every Cloudflare site, and ONE commit for all of step 8).** Four parts, from the threat model's T28, T23, T31 and
   decision 13. What's there today:
   - **Done already:** lists in pages of 50 (T28a); 2,000 entries a list and 20 per author an item (`lists.js`);
     group posts 10 per 10 minutes and 50 a day per member (`POST_RATE`); @here 3 a day per member, 10 per group;
     identity documents 4 KB and 20 passkeys; `check` calls 200 points (the rest dropped quietly).
   - **Missing:** nothing limits what one caller reads from a site (a friend's site can pull every second, or open a
     thread a thousand times); nothing limits one writer's records *across* posts (20 on each of 500 posts is 10,000
     records, about 60,000 rows written, 60% of the day); notices are capped per *host* (60 a day from Ann's site, 500
     in all), so Dave mentioning Cat on five friends' posts gets five allowances, and one member can use up a group's;
     `/_p/records`, `/_p/notes` and the group's `/_p/*` read the whole body with no size limit; and nothing warns anyone
     their Cloudflare account is near a limit.
   - **8a. Serving allowances (T28b).** Each caller (by identity, after their signature checks) gets a daily allowance
     on each site: **2,000 calls and 50,000 rows read** (2% of the account's requests, 1% of its reads). Rows are the
     real ones SQLite reports for that call (`rowsRead`, added up in `sqlite.js`), so nothing is guessed. Counted in
     the site object's memory, by UTC day, so it costs no rows; a caller past a quarter of either is also saved (one row,
     `allowances`, rewritten at most every 10 minutes), so going quiet for two minutes to let the object sleep doesn't
     reset it. Over it: `429` with `retry: <next midnight UTC>`. Covers every `/_p/*` call friends and members make, and
     notes and receipts in. Not the owner, and not photo links (one row each, already short-lived).
     - **Our own sites honour it:** a `429` from a friend's or group's site is "busy until …", never "not answering"
       (today `friendcopies.js` counts any failure as missing, and Home would soon say so). Pulls and checks to that
       host wait until the time given; opening a thread there says "Ann's site has had a lot of requests from you
       today. Try tomorrow."
     - **What it can't do:** refused calls still count toward Cloudflare's 100,000 requests (section 10), so it holds
       back a buggy or greedy site, not a determined attacker; and it's per identity, so many identities together (in
       a group, only ones an admin let in) can still add up.
   - **8b. Caps per writer (T23, T19).**
     - **Records:** a host takes at most **200 records a day from one writer** across all its posts (on top of 20 an
       item). Never counted: deletes, leaves, the owner's own on their own site, and admins' removals and calling off
       (a spam clear-up mustn't stop half way). One count from the `authored` index (step 7), which already has the
       writer and when.
     - **Mentions and replies, by the writer's key:** `notices` gains `author` (the record's writer). On top of today's
       per-host caps, at most **20 notices a day from one writer**, across every friend's site and group, and **5 of
       them to the phone**. A blocked writer's are already dropped (7c). @here stays one a day per group to the phone.
     - **Friend asks and introductions** are already per site and per key (connect.js); no change.
   - **8c. Size bounds before anything's read (T31).** Every `/_p/*` body read through one helper with a 64 KB limit
     (`413` past it), before the signature is checked or a row read. A `check` with more than 200 points is refused,
     not trimmed, so a site can't think it was answered in full.
   - **8d. The busy-account warning (decision 13).** On Cloudflare only (self-hosted sites have no daily limits).
     - **Counting:** each site object adds up its own requests, rows read and rows written for the day (the same
       counters as 8a), saved to a `usage` row (one a day) at most every 10 minutes: about 150 rows written a day.
     - **Groups report to their owner:** a group's site adds its day's figures to its answer to `/_p/items?since` when
       the caller is its owner (who pulls hourly anyway), so no new calls. The owner's site adds them to its own.
     - **When:** over half of any daily limit (50,000 requests, 2.5 million rows read, 50,000 rows written) on 3 of the
       last 7 days. **What:** a calm box on Home, until a quieter week, never a block: "Your Cloudflare account has been
       busy: over half its free daily allowance on 3 days this week, mostly Walkers. If it reaches the limit, your site
       and groups pause until midnight UTC (shown in your time). Closing a group you no longer need frees it up." With a figure per group, so the
       owner can see which.
     - **An estimate, and says so:** it misses the photo store's object and anything else in the account that isn't
       afterwrd. The exact figures need Cloudflare's analytics (another Connect, with a scope our sign-in app may not
       have), so that's left out.
   - **Tests:** a knob (`TEST_ALLOWANCE`, small numbers) as for the other short-schedule tests. `feed.mjs`: a friend
     over the allowance gets `429`, their site shows "busy", not missing, and carries on the next day (`TEST_DAY_SECONDS`);
     201st record refused, a delete still taken; 21st mention from one writer via two friends' sites kept quietly, not
     pushed. `groups.mjs`: the same for members; an admin's removals past 200 still taken; the owner's site getting
     its group's figures and showing the box (figures forced with a test-only setting). Bodies over 64 KB refused on
     each `/_p/*` route.
   - **Questions for Ste:**
     1. **The allowance's size.** Recommended: 2,000 calls and 50,000 rows a caller a day, per site. By section 8's
        figures, a busy real reader uses well under 200 calls and 5,000 rows on one site a day. Or: tighter (500 calls, 20,000
        rows), which stops a bad actor sooner but risks a heavy real user on a 1,000-member group.
     2. **What a reader sees over it.** Recommended: "Ann's site has had a lot of requests from you today. Try
        tomorrow." on the thread, and Home's copies stay as they are. Or: say nothing and show the last copy.
     3. **Who gets the busy warning.** Recommended: every Cloudflare site, since a person with 1,000 friends can get
        there too; most never see it. Or: only sites that own a group.
     4. **Commits.** Recommended: one for all of step 8, after the full suite is green.
   **8 progress (21 Nov, built, not committed):**
   - **8a:** `src/base/allowances.js` (`admit`, `settle`, `OverAllowance`); `limits.js` holds `LIMITS`, `ACCOUNT`, the day
     (`dayOf`, `nextDayAt`) and today's usage counters; rows per call come from the request's own timing (`timing.js`
     `noteCaller`, `requestCaller`), which already added up `rows_read`. Admitted in `friendCalling`, `siteCalling`,
     `signedMember` (not the group's owner) and `signedGroup`; `app.js` answers `OverAllowance` with 429 and `retry`.
     `callFriend` passes `retry` on (`busyUntil`); friends' and groups' pulls wait until then and count it as there,
     not missing; opening a thread says so. Migration 0042 (`allowances`, `usage`, `notices.author`).
   - **8b:** `listhost.js overDailyRecords` on `/_p/records` (friends' and groups') and new group posts.
     `keepNotice` takes `author`; `buzz.js writerMayBuzz` for the phone.
   - **8c:** one gate in `app.js` for every POST to `/_p/`, `/_member/` and `/_group/` (64 KB, then the bytes handed on
     so later code can read them again); `answerCheck` refuses more than 200 points with 413.
   - **8d:** `sqlite.js` counts every statement's rows; `app.js` counts requests; saved every 10 minutes (`usage`,
     Cloudflare only). A group's site adds `usage` to `/_p/items?since` for its owner; `groupcopies.js` keeps it
     (`group:<id>`, only days that changed). Home's box lists each one's share: "(Walkers 67%, your own site 33%)".
   - **Changed from the plan:** a group post counts as a record (and each photo with it), so it's refused past the
     daily cap too; a group's members list (joins, approvals, roles) doesn't count, or an owner letting people in would
     use up their posting. Tests are a new suite, `limits.mjs` (44), with small limits on each site (`TEST_LIMITS`,
     `TEST_DAY_SECONDS`), rather than in `feed.mjs` and `groups.mjs`, whose own flows would trip over them. The box
     says "until it resets at midnight UTC" rather than a local time.
   - **Not done:** a 429 to an Outbox note is retried on its usual schedule rather than held until `retry` (notes are
     few, and a refused retry costs the receiver nothing but a request). The usage figures miss the photo store's
     object and the Outbox objects' own rows.
9. **A scale run at 1,000** friends and members against section 8. Include end-to-end tests with misbehaving hosts:
   editing, dropping, separate versions, replaying old versions, reordering, made-up voters.
   **9 in detail (21 Nov; Ste chose all four recommendations: the 1,000-friend person and a 1,000-member group owned by
   someone else, up to 5 CHF on Exoscale after a rehearsal here, the Cloudflare measurements, and two commits).** Three parts: bad hosts between real sites (9a),
   the scale run (9b), and the two limits only Cloudflare itself can show (9c). What's there today:
   - **Bad hosts already tested:** `lists.mjs` checks the list code directly (an entry dropped, two swapped, words
     changed, another record put in an entry's place, a head the host didn't sign, a list cut short, a comment slipped
     in after closing). Between real sites: `feed.mjs` and `groups.mjs` (words changed and a comment dropped by the
     host's database, a group rewording a post or making one up, forged notes, a forged event tally), `mentions.mjs`
     (a receipt for a version the host doesn't show), and step 7's checks (removed, missing, "signed as you").
   - **Not tested between real sites:** reordering; a host going back to an older version of a conversation, or
     showing a reader one version and then another (`copies.checked_n` and "has changed this conversation since you
     last saw it" are built but never tested end to end); made-up people voting, answering or joining; a removal
     marker the host made up ("removed by Cat, an admin" without Cat's signature, noted as untested in step 7); an old
     note sent again; one host passing off another's conversation as its own.
   - **The scale harness is still afterwrd 1:** `test/scale/drive.mjs` posts unsigned (`/_admin/posts`,
     `/_feed/comments`), makes old groups, and measures `/_peer/feed` and `/_member/notify`, which are gone. Only the
     rate windows can be squeezed (`TEST_SQUEEZE`); the hourly pulls, the background checks' schedule and the
     allowances' day can't, so a squeezed day would pull 8 times too rarely. Nothing about afterwrd 2 has been measured
     at scale: not memory per site, not rows.
   - **9a. Misbehaving hosts, end to end.** A new suite, `hosts.mjs` (three sites and a group, `run_hosts`, in the
     default list). Each bad host is its database edited by hand between reads, as the existing tests do: whoever runs a
     site can do that, and it keeps a "misbehave" switch out of the app. Where a host needs to sign a bad version, the
     test signs with its hosting key from `settings`, as a modified site could.
     1. **Reordering:** two comments swapped, signed again by the host. Readers: "doesn't add up".
     2. **Going back to an old version:** the list and signed head as they were before Cat's comment, kept from
        earlier. Ann's site, which saw the longer one: "has changed this conversation". Dave, opening it for the first
        time: shown clean (section 10 says so). Cat's background check: "missing".
     3. **Separate versions:** the host rebuilds the list without Cat's comment and signs it. Ann (saw it before):
        "changed"; Dave: clean; Cat's check: missing; Cat's comment mentioned Dave, so his receipt says "hidden".
     4. **Editing a post's words** without a signed change: shown as signed (friends' posts; groups have this already).
     5. **Made-up voters,** two ways. The group's host alone makes five identities of its own and puts their joins and
        votes in: no admin signed them in, so members' sites refuse them (the members list doesn't add up, and the
        votes are "unexpected"). The group's owner, who can sign people in, lets five made-up people in: their votes
        count, but split ("8 people answered, 3 you know"), and they're shown as strangers, not hidden.
     6. **A made-up removal:** a marker saying Cat (an admin) removed something, not signed by her: shown as left out,
        and the writer told "missing", not "removed by Cat".
     7. **An old note sent again:** a reply note and a mention note replayed: no second notification, nothing pushed.
     8. **Someone else's conversation:** Bob's site serving Ann's signed post and thread as its own item: refused.
     About 40 checks. If any finds a hole, the fix goes in with 9a.
   - **9b. A scale run for afterwrd 2.** The harness rewritten, and the afterwrd 1 steps deleted, not kept alongside:
     - **Owners in Node,** as now (software passkeys through the real sign-in), plus the recovery-code step and a
       browser key each, so every post, comment, vote, answer, join and approval is signed in Node with
       `public/static/signed.js` and `records.js` and sent to the routes the pages use.
     - **Squeezing the schedules:** `TEST_SQUEEZE` (self-hosted with `TEST_SCALE` only, as today) also divides the
       hourly pulls (friends and groups), the background checks' schedule and the day used for allowances, caps and
       usage, so a squeezed day behaves like a real one.
     - **The network, section 8's two cases:** Hal, with 1,000 friends; a group of 1,000 members owned by Olu, who has
       a few friends, so each of section 8's tables is measured on its own account (and Hal's plus the group's added up
       as the worst case of a creator with 1,000 friends); 1,000 others, each Hal's friend, in the group, and friends
       with about 10 of each other. About 1,000 sites.
     - **The day, section 8's assumptions,** squeezed 8 times into 3 hours: everyone posts 2 items; each gets about 10
       comments, votes or answers; Hal's are opened by 100 friends; Hal visits Home 10 times and opens 5 threads; the
       group gets 50 posts with 20 entries each, a third with a photo, and members open it 3 times and 5 of its threads.
       With the real limits (allowances, caps), which should never be hit by honest sites.
     - **The one-offs:** Hal's day one (1,000 friends' copies made); one post of Hal's reaching all 1,000 (how many
       Outbox runs, and how long until the last arrives); an @here to 1,000; a 1,000-member poll whose thread everyone
       opens.
     - **Measured:** requests in, rows read and written per site per day, set against section 8's tables; calls per
       run and Outbox runs; memory per site; the slowest runs; anything refused (`429`, caps), which should be nothing;
       anything that doesn't check, which should be nothing.
     - **Where:** first on this Mac with about 60 sites (free), which also measures memory per site. Then Exoscale:
       one `cpu.huge` (32 GB, 0.47 CHF an hour) if a site needs under about 25 MB under load, otherwise two, with the
       existing safety net (power-off at the end, watchdog, `EXO_MINUTES` cap of 300). About 4½ hours: about 2 CHF
       on one server, about 4 CHF on two, at most 4.7 CHF.
   - **9c. Cloudflare's own limits** (sections 8 and 11), with a throwaway Worker in the second Cloudflare account
     (the one with no live site), deleted afterwards. It uses a few thousand of that account's free daily requests.
     - **Outgoing connections:** an object sending 40 calls in one run to a deliberately slow Worker (0.5–1.5 s, a few
       hanging for 30 s): how long the run takes, and whether only 6 go at once.
     - **Wall-clock time:** how long one alarm run of an object can go on, on the free plan, before it's stopped.
     - **CPU on Cloudflare's machines:** checking a 50-entry thread page and a fat note's chain, against section 11's
       workerd figures (which allowed double).
   - **What comes out:** the results written up here (section 8's tables with the measured figures beside them) and in
     `docs/speed-and-scale-plan.md`. Anything over section 8's figures is listed with a suggested fix; fixing is a
     separate decision.
   **9a progress (21 Nov, built; full suite running; not committed):** `test/e2e/hosts.mjs`, 37 checks, `run_hosts` (in
   the default list). It found three holes and one wrong expectation of mine:
   - **A friend's post showed the words its site said it had** (case 4). A friend's site isn't its owner's browser, and
     a bad release or a taken-over account could change them. Fixed: `itemForFriend` now sends the writer's signed edits
     and changes with each post (`records`, as groups already did), and `keepCopy` works every post out from what's
     signed (`signedNow`), friends' as well as groups'. `memberItem` reuses the list it has already read.
   - **A writer's background check believed any signed `remove`** (case 6): a host could show Ann's signed removal of
     Cat's comment, which Ann had no right to make, and Cat was told "Ann removed your comment". Fixed: the check takes a
     removal only from the friend whose post it is, or in a group from its owner or an admin (the group now sends the
     owner's signed `role` for admins who removed something, as it does for calling off: `answerCheck` `rolesOf`).
   - **A comment left out altogether wasn't noticed by its writer on opening the thread** (case 3: only emptied entries
     were). Fixed: `compareThread` also counts as missing anything of the owner's the host gave a receipt for, from the
     first point shown on, that isn't there, if it was taken before the thread was asked for (so a comment sent from
     another tab meanwhile isn't counted). A host can only leave out the newest records this way, since a record someone
     later saw breaks the list if it goes.
   - **A thread that didn't add up still showed the host's own poll count** (case 5). Now a poll is counted from what
     checked, up to the break, never from the host's totals.
   - **Not a hole, but not what I'd said in the plan:** readers don't check that whoever votes or comments in a group was
     let in. Section 10 already says so ("Made-up people": a host or a group's creator can make people up; they're
     counted apart and shown as strangers), and a group's site runs on its creator's own account. So case 5 tests what
     section 10 promises, both ways (the group's site alone, and the owner letting them in). Closing it would mean
     members' sites keeping a checked copy of each group's members list and checking every author against it: a
     decision for Ste, not done.
   - **Case 2's writer-side check:** going back to an old version is caught by readers ("has changed this
     conversation"); the writer's own comment that the old version lacks is found by the background check, not on
     opening (its receipt is past the old end, and a thread read just before a record is taken looks the same).
   - **Test helper note:** a list's running heads start from `""` (lists.js `Rules`), not from nothing.
   **9b progress (22 Nov, rehearsing here; not committed):** the harness rewritten (`test/scale`: `drive.mjs`, `net.mjs`,
   `analyse.mjs`, `vm.sh rehearse|section8`, `lib.mjs` passkeys kept, `social.mjs` gone); the hourly pulls and the
   background checks' schedule squeezed with `TEST_SQUEEZE` (`rateWindow`), and the daily limits' day too. The
   rehearsal (60 people, a group of 60, a day squeezed 72 times into 20 minutes) set up cleanly: every owner signing,
   every post, friendship, join and approval signed. Its first days found, on the group's site above all:
   - **Notes worked out once per recipient:** each Outbox run made 641 separate statement calls into the site's
     object (about 16 per note it sent), and on Cloudflare each is a billed request: 264,645 requests in the group's
     day, 2.6 times the free allowance, for 60 members. Fixed: a note's shared parts (`notes.js noteFor`,
     `groupnotes.js groupNoteFor`) are worked out once a run and only photo links per recipient.
   - **Every request read every identity the site knows:** `keys.js ownIdentity` read the whole `identity_seen`
     table (thousands of rows on a site with 1,000 friends) to read the owner's own few documents. Fixed: only theirs.
   - **Every member's call scanned the members:** `group_members` had no index on `origin` (migration 0043), and
     every pull read the whole members list for the group's description. Fixed: kept in memory until the signed
     members list moves on (one row to check).
   - **The Outbox read its whole queue every run:** no index on `due` in `fat_notes` and `note_retries`; the group's
     had 4,016 retries waiting, read several times a run (19,000 rows a run). Fixed: indexed.
   - **The harness itself:** a squeezed network is never quiet, so waits for quiet became fixed waits; members' sites
     refused 11,182 of the group's notes for being over the day's allowance because the allowance's day wasn't
     squeezed (now it is); about 6% of group comments fail on the harness's injected network failures (a comment
     calls the group twice).
   - Pulls of the group still read about 370 rows each (section 8 planned 7); to be measured again with the fixes.

   **9b results (22 Nov): the run at 1,000** (`test/scale/out/exoscale-multi/section8-20261122-1645/report.md`; 4 ×
   `cpu.huge`, 1,003 sites, a day squeezed 24 times into an hour, 46,299 actions; about 4.7 CHF in all, with a 2-server
   check first and two stops for fixes). Every figure is the whole day's, counted as Cloudflare bills it (every run of
   every object):

   | Account | Requests | Rows read | Rows written | Section 8 planned |
   | --- | --- | --- | --- | --- |
   | The person with 1,000 friends | 11,928 (12%) | 368,761 (7%) | 22,668 (23%) | 9,800 / 34,000 / 16,000 |
   | The group of 1,000's site | 77,418 (77%) | 7,639,547 (153%) | 20,167 (20%) | 23,500 / 170,000 / 8,300 |
   | Its owner's own site | 339 | 46,544 | 2,880 | |
   | Everyone else (median) | 536 | 35,397 | 2,849 | |

   - **A person with 1,000 friends fits easily;** writes are the closest (23%). One post reached all 1,000 friends in
     38 Outbox runs (longest 5.4 s, no call refused): half within 48 s, 90% within 105 s, the last on retries after
     7 minutes.
   - **A busy group of 1,000 doesn't fit yet:** its reads are 1.5 times the free plan's and its requests three
     quarters, mostly from:
     1. members' sites looking each other up: every comment and note found its members by identity with no index
        (2.4 million rows). **Fixed after the run** (migration 0043 `group_members_identity`), not yet measured.
     2. members' pulls (13,874 a day, about 290 rows each): each sends the identity, delegations and profile of every
        writer of every changed post, which the member's site mostly has already. To decide: members' sites say what
        they know, or the group sends only people new since.
     3. the Outbox's statements, each a call into the site's object: 54,737 of the 77,418 requests. To decide: run the
        Outbox's work inside the site's object, or batch its statements.
     4. a poll everyone answers and opens: 3,619 rows read for each open of a 1,000-vote poll (3.6 million if all
        open it), and 5.6 s to open; 947 of 999 votes taken (the rest the harness's injected failures).
   - **Letting 1,000 people in** fetched and checked the whole members list for every approval (quadratic: the second
     500 took 10½ minutes). It found two bugs, fixed: the members list was sent from a checkpoint past 500 entries
     (no member's site could check it: `readList` `whole`), and past about 500 members it was over the 2 MB a reply may
     be (`membership.js` allows 8 MB for it). To decide: admins fetch only what's new since they last checked.
   - **Memory:** the busiest process (the hubs and group) peaked at 1.8 GB for 16 sites, with no swap; each site's own
     heap stays small (rehearsal: 10–15 MB, the group's 40 MB), well under Cloudflare's 128 MB.
   - **Harness fixes on the way:** an empty process (1,003 sites in 64 of 16), the groups step marked done after giving
     up on members, and `vm.sh` settings `SCALE_DAY`, `SCALE_FRESH`, `SCALE_REBUILD`, `SCALE_FROM` for restarting.

   **Options for a group of 1,000 (22 Nov, for Ste to choose).** From the run's figures for the group's site (one day:
   77,418 requests, 7.64 million rows read; the free plan's 100,000 and 5 million). The index added after the run
   (`group_members_identity`) should take about 2.4 million rows off the reads, to about 5.2 million (104%); that's an
   estimate until measured. The rest, biggest first:
   1. **Members' pulls send what members already have** (13,874 pulls, about 290 rows each: 4.0 million rows). A busy
      post changes with every comment, so most pulls send several posts again, each with the identity, profile and
      delegations of everyone who wrote its records, nearly all of which the member's site has kept from before.
      - **A (recommended):** the group sends only the people and delegations it has learnt since the pull's `since`
        (each row already has when it was learnt), and a member's site missing one asks for just those
        (`/_p/people?ids=`, a few rows). About 1.9 million rows a day fewer; the protocol gains one small call.
      - **B:** also, a post whose own records didn't change (only comments on it) is sent as its list point alone, not
        whole. A further saving on top of A; members' copies need a small change to keep the rest as it was.
      - **C:** members say what they hold. Exact, but a pull would carry a list of up to 1,000 people: worse.
   2. **The Outbox's statements are each a billed request** (54,737 of the 77,418). The Outbox is its own object, and
      each statement it runs on the site's database is a call into the site's object.
      - **A (recommended):** the Outbox asks the site's object once a run for every note body it needs (one call,
        worked out next to the database), then sends them. About 50,000 requests a day fewer, which would put the
        group's site near section 8's 23,500.
      - **B:** batch the Outbox's statements: fewer calls, but still several a run, and every new kind of note has to
        remember to.
      - **C:** do the sending in the site's object itself (no Outbox object). Fewest requests, but sending would share
        the site's one thread with its pages, and a slow friend could hold up a page.
   3. **Opening a big poll reads it whole** (3,619 rows and 5.6 s for 1,000 votes; 3.6 million rows if all 1,000 open
      it). A member's site asks for the whole conversation on every open (from its latest checkpoint past 500
      entries), never only what's new since it last checked, though it keeps that point (`copies.checked_n`).
      - **A (recommended):** a member's site asks only for entries after the point it checked last, and keeps a poll's
        count as it checked it, adding new votes as they come; with option 1A the people it already knows aren't sent
        again. A first open of a big poll stays as it is today; every open after costs only what's new.
      - **B:** also show a big conversation a page at a time (the newest 50), counting a poll from the host's signed
        checkpoints. Cheaper first opens, but the count would rest partly on the host's word for anything before the
        reader first checked.
   4. **Each approval fetches and checks the whole members list** (quadratic: the second 500 members took 10½ minutes,
      and at 1,000 members each fetch is about 4.6 MB).
      - **A (recommended):** an admin's site keeps the members list as it last checked it (who's in, roles, where it's
        up to) and fetches only entries after that point. An approval then costs what's new since the last, whatever
        the group's size; the 8 MB allowance for the list could go back to 2 MB.
      - **B:** one signed `approve` that lets in several waiting people at once ("Let them all in"). Fewer fetches when
        many ask at once, but a change to the members list's records, and each approval still fetches it whole.
      - **C:** leave it: letting people in is rare once a group is going, and each approval at 1,000 members takes a
        second or two. The cost is mostly when a big group starts.
   - **Recommended order:** 2A and 1A first (together about two thirds of the reads and requests), then measure again
     with a smaller run (one hub, a group of 1,000, a shorter day: about 2–3 CHF); then 3A and 4A. All four keep what
     readers can check as it is: nothing is taken on a host's word that's checked today.
   - **Ste chose (22 Nov):** all four recommended options (1A, 2A, 3A, 4A), in the order I think best, before step 10;
     no Exoscale run to measure them for now. Order: 2A, 1A, 3A, 4A.
   **Progress on the four (22 Nov, built; full suite running; not committed):**
   - **2A:** the Outbox asks the site's object once a run (`Outbox.prepareNotes` → `outbox.js prepareNotes`) for each
     recipient's note body and the signed call that sends it, worked out next to the database; the Outbox only sends.
   - **1A:** migration 0044 (`known_delegations.learnt_at`, an index on `identities.updated_at`, and a trigger marking an
     identity changed when its profile is); a pull with `since` sends only people and delegations learnt since, found
     by time (`friendhost.js learntSince`), and a member's site keeps the delegations it's sent and asks for any it's
     missing (`POST /_p/people`, `groupcopies.js fillGaps`). Tested in `hosts.mjs` (a member's site with none kept).
   - **3A:** bigger than the option said: members' sites didn't keep conversations at all, only how far they'd checked.
     Now they keep each one as checked (`threads.js`, table `thread_cache`, gone with its copy by trigger), ask only
     for what's after (`/_p/items/<id>?after=`), check it from there, and throw away the words of anything a later
     delete or removal is about. A conversation with an entry that failed its check, or went with nothing signed, isn't
     kept, so a bad entry is read again rather than kept for good. If what's new doesn't follow on, it's read whole, as
     before, and "has changed this conversation" works as it did. So a host changing words a reader has already checked
     no longer shows on that reader's page: it shows what it checked (`feed.mjs` tests both, and reads afresh to test
     the first read).
   - **4A:** a member's site keeps the group's members list as checked (same table), and fetches only what's after
     (`GET /_group/members/list?after=`): it rebuilds who's in from what it kept, without checking signatures again
     (`checkList` takes rules already built), and checks only the new entries (`groupjoin.js checkedMembers`).

   **9c progress (21 Nov, measured on Cloudflare):** two throwaway Workers in the project account (`9d5fae7c…`, which
   also runs the installer and the sign-in app; a few thousand of its 100,000 daily requests), `afterwrd-limits-probe`
   (with an object) and `afterwrd-limits-slow` (answers after `?ms=`). The probe checks a real 50-entry thread page
   (5 writers, made in Node with afterwrd's own code) with `src/signed/lists.js`, and Cloudflare's own CPU time per request
   comes from `wrangler tail`.
   - **6 calls at once, confirmed:** 40 calls to a site answering in 0.6 s took 4.3 s from a request and 4.25 s from an
     alarm, ending in waves of 6 every 0.6 s; 12 took 1.2 s. With the Outbox's 5-second timeout a hanging friend holds
     one of the 6 for at most 5 s, so a 40-call run is about 4–10 s, not section 8's 35 s.
   - **Processing is 10–20 times section 11's figures:** checking the 50-entry page took a median 23 ms of CPU inside a
     warmed-up object (15–35 ms), and 29–47 ms in a plain Worker; one record's whole chain, cold, about 2–5 ms. Section
     11 had 1.2 ms (workerd, warmed by 3,000 runs) and allowed 2.5 ms. **Found why:** nothing remembers a delegation
     once checked, so every record runs the passkey's whole WebAuthn check again (`checkRecord` → `checkDelegation` →
     `@simplewebauthn` `verifyAuthenticationResponse`): 50 passkey checks for a page by 5 people, not 5. The fix is to
     remember each proof's answer (the same inputs always give the same one).
     **Fixed (uncommitted, with 9b):** `identitychain.js checkPasskeyProof` remembers each proof's answer (up to 5,000 in an
     isolate). Measured again on Cloudflare: the page check takes a median 12 ms in an object, settling to 8–9 ms; a
     record's chain about 1 ms. Still several times section 11's figure, but well within the 30 s an object gets.
   - **An alarm run gets 15 minutes of wall-clock time.** One that went on calling a 20-second site was cut off at 14.7
     minutes, just before its 45th call ended, and Cloudflare retried it from the start 6 times, then gave up. The Outbox's runs take
     seconds; nothing in afterwrd comes near it, but a run cut off is run again in full, so long work must stay in
     small runs.
   - **Cleared up:** both Workers deleted (22 Nov); their addresses answer 404. The probe's code stayed in the session's
     scratchpad.
 with 1,000 friends and a 1,000-member group owned by someone else, about
        1,000 sites in all. Or: the group owned by Hal (one account carrying both, the worst case, but the two tables
        can't then be told apart); or the bigger social model (3,000 people, about 17 CHF last time, over budget).
     2. **Spending on Exoscale.** Recommended: up to 5 CHF, after a free rehearsal here; I tell you whether it's one
        server or two, and wait for your yes, before creating anything.
     3. **Cloudflare measurements (9c)** in the second account. Recommended: yes. Or: skip them, and leave both
        limits marked unmeasured.
     4. **Commits.** Recommended: two. 9a on its own (tests, and any fixes they need), after the full suite is green;
        then 9b and 9c together (harness, the squeeze knob and the results).
10. **Migration.**
   **10 in detail (22 Nov; Ste chose all four recommendations: writers re-sign others' words from their own copies, votes
   and answers not carried; old groups carried over in place; one breaking 2.0.0 release with signing set up at first
   sign-in and no last 0.58 release; one commit for each of 10a to 10e). Upgrade tests start from v0.58.2 unless Ste
   names an older version a real site runs.** What's there to carry over, and where afterwrd 2
   already stands:
   - **Kept read-only since 4e and 6e, still in afterwrd 1's tables:**
     - **on each site:** the owner's posts (`posts` with source `afterwrd`), with their photos (`media.post_id`),
       earlier words (`post_versions`), polls and votes (`polls`, `poll_votes`), events, guests and answers (`events`,
       `post_audience`, `event_answers`); every comment on them, the owner's and friends' (`comments`, with the
       writer's address, and `comment_versions`);
     - **what the owner said on friends' old posts** (`comments_elsewhere` and its versions), and in old groups
       (`group_mine` and its versions);
     - **on an old group's own Worker:** `group_posts`, `group_comments`, `group_photos`, `group_polls`,
       `group_poll_votes`, `group_events`, `group_event_skips`, `group_answers` and their versions, and its members
       (`group_members` with addresses, no identities).
   - **Not touched by migration:** the Facebook archive, albums, files, passkeys and settings.
   - **Already works across the switch:** friendships carry over by address. The first signed call ties each friend to
     the identity at their own address (`calls.js` `friendPerson`, `friendCalling`), just as afterwrd 1 trusted
     their address. The auto-updater brings the groups an owner made up to the site's version, as now.
   - **Missing:** a friend whose site is still on afterwrd 1 has no identity, so pulls fail as "not answering"
     (`friendcopies.js`, status 0), and after a while Home says their site has gone. Nothing turns old posts into
     items, nothing brings anyone's words over, and the old rows are never cleared out.
   - **Writers' own copies.** Every comment, and every post in a group, exists twice: once on the host, and once in
     its writer's own `comments_elsewhere` or `group_mine`. That's what makes re-signing safe. Votes and event answers
     were kept only by the host.
   - **10a. Crossing over (the release itself).**
     - **One release, 2.0.0, breaking.** Migrations 0026 onwards run on update, and once they have, the updater never
       puts 0.58 back. Check this holds for 0.58.2's updater (`switchCarefully`'s `migrated`). The Update page says
       "This one can't be undone. Download everything first if you'd like a copy."
     - **Signing is set up at the first sign-in after the update, without a "Not now".** Until it is, the site has no
       identity and can't reach anyone. Today that page offers "Not now" (step 2c).
     - **A friend still on afterwrd 1:** their site answers, but there's no identity at their address. Home says "Ann's
       site hasn't moved to afterwrd 2 yet. You'll see her posts once it has." Their site is asked daily rather than
       hourly, and never counted as gone. The same applies to a friend who has updated but hasn't signed in yet.
     - **Friend asks and links made before the update** carry on as they are (checked in 10a): links are only token
       fingerprints, approving an ask is local, and the identity is learnt at the first signed call.
   - **10b. Your own old posts become signed items.**
     - **"Bringing things over":** a job run by the owner's own pages, because only their browser can sign. It runs
       on any page while they're signed in, with no prompt (the browser key is already delegated). A line on Home
       shows how it's going. It carries on at each visit until it's done, or 30 days have passed. 10c and 10d use the
       same job.
     - **Each old post becomes an `item`, oldest first:** its current words, each photo as its own item, a poll with
       its options and the owner's vote, and an event with its details, invited as now.
     - **Dates:** a new optional signed field, `before`, holds the original time. Readers show it in place of the
       host's time. A host takes `before` only for its own old row, with the same time.
     - **Not carried:** earlier words. They stay in Download everything until the clear-out (10e).
     - **No notes:** brought-over posts aren't "new". The exception is an upcoming event, whose invitations go out
       again. A guest who hasn't moved yet is invited when they arrive, until the 30 days end.
   - **10c. Others' words, brought over by their writers (decision 9).**
     - **Both copies must agree.** A writer's site signs only from its own copy, and the host takes a record only if it
       matches its own old row: the same address, old id, words and time. So a host can't put words in anyone's
       mouth, and a writer can't add to history.
     - **How:** once the host's old posts are items, each writer's site asks the host, giving the old ids in its own
       copy (`POST /_p/before`). The host answers with the new item ids. An old comment on one photo (target
       `photo-<sha256>`, made on that photo's own page) goes to that photo's own item, not the post's. At the writer's next visit, their browser
       signs a `comment` for each, with `before`, chained by `prev` in original order. The host holds these aside,
       outside the list.
     - **The old post is frozen while this happens.** Friends see it with "Comments from before afterwrd 2 are being
       brought over until 21 Dec", and nobody can add a comment. It reopens when every writer with words there has
       answered, or 30 days after the host's update, whichever comes first. The host then adds what came, in its
       original order. Anything never re-signed is dropped.
     - **Votes and event answers aren't carried,** since only the host kept them. An open poll or upcoming event says
       "Answers from before afterwrd 2 weren't brought over", and people answer again.
     - **Other rules:**
       - brought-over records don't count toward the 20-an-item or 200-a-day caps, and nobody is notified about them;
       - mentions are kept where the person's identity is known;
       - each comment gets a `sent` row with its receipt, so step 7's checks cover it, and its `comments_elsewhere`
         row goes.
     - **Every site does both:** it hosts its own posts, and brings over what its owner wrote on friends' posts.
   - **10d. Groups from afterwrd 1 (a choice; see question 2).**
     - **Recommended: carried over in place,** at the same address, with the same name.
       - **The group's identity:** at the owner's first sign-in, their browser signs one for the existing Worker,
         as claiming does (6a and 6e).
       - **Members:** each member's site notices the group now has an identity, and at their next visit their browser
         signs `join`. The owner's browser approves joins from old members' addresses at its next visit, so the
         members list's rules don't change. Old admins come back as members, and the owner makes them admins again.
       - **Posts and comments:** as in 10c, from each writer's `group_mine`. Posts are re-signed as items, then the
         comments on them. The group's posts are frozen until everyone has answered or 30 days have passed, then put
         in original order. A post whose writer never comes back goes, with its comments.
     - **Or:** the old group stays as it is now (each member sees only their own words, read-only). The owner makes a
       new group and invites people, and the old Worker can be deleted.
   - **10e. Clearing out.** At the end of a site's 30 days, the old rows go:
     - the owner's afterwrd 1 posts and everything on them;
     - `comments_elsewhere` and `group_mine`;
     - an old group's `group_*` tables.

     The Facebook archive stays. Download everything includes the old rows until then. The empty tables are dropped by
     a migration in the release after.
   - **Tests:**
     - **A new suite, `crossover.mjs`:** Ann, Bob, Cat and a group start on v0.58.2, with posts, photos, comments both
       ways, a poll with votes, an upcoming event with answers, and a group with posts and comments.
     - **The switch:** Ann updates first, so Bob shows as "hasn't moved yet". Then Bob and the group update, and Cat
       never does. A short window (`TEST_BEFORE_SECONDS`) stands in for the 30 days.
     - **What should happen:** posts keep their dates, Bob's comments come over in order, Cat's go at the end of the
       window, an open poll asks again, the group's members re-join, its posts come back in order, and the old rows
       go. The Facebook archive is untouched.
     - **Tampering:**
       - a host claiming a comment Bob never wrote (Bob's site won't sign it);
       - Bob claiming one Ann's site never had (refused);
       - different words or times (dropped).
     - **`upgrade.mjs`** runs from v0.58.2 as now, plus the oldest version a real site runs.
   - **Questions for Ste:**
     1. **Others' words on old posts (decision 9).** Recommended: their writers re-sign them from their own copies.
        Both copies must agree. Old posts are frozen until everyone has answered (30 days at most), and what isn't
        re-signed is dropped. Votes and answers aren't carried. Or:
        - **B.** Keep them for good, labelled "from before checks", on the host's word alone. A host could then invent
          them.
        - **C.** Carry only each person's own posts, and the comments they wrote on them. Others' words stay in the
          owner's Download everything.
     2. **Groups from afterwrd 1.** Recommended: carried over in place (10d). Members re-join automatically at their
        next visit, the owner's browser approves them, and posts are re-signed as in 10c. Or: leave them read-only as
        now, and start new groups.
     3. **The release.** Recommended:
        - 2.0.0, in one breaking release;
        - signing set up at the first sign-in, with no "Not now";
        - no last 0.58 release: afterwrd 1 sites see afterwrd 2 friends as not answering until they update, a day or
          so with automatic updates.

        Or: a 0.58.3 first that tells afterwrd 1 sites "Ann has moved to afterwrd 2: update to see her posts". Also:
        which versions do real sites run, so the upgrade test starts from the oldest?
     4. **Commits.** Recommended: one for each of 10a to 10e, each after the full suite is green. Or: one for all of
        step 10.
   - **10d in detail (22 Nov, after 10c; Ste chose "carried over in place" from the outline above, and what that takes
     is more than the outline said, so it's put to him again before building):**
     - **What an afterwrd 1 group is now:** its Worker runs afterwrd 2's code (the owner's updates bring it along) with
       its old tables untouched (`group_posts`, `group_comments`, `group_photos` with the files, polls, events,
       answers, versions) and its old members in `group_members` with no identity. Its owner's site and each member's
       have its `groups` row with no identity, and each member's own words there in `group_mine`.
     - **Its identity:** the owner's site can run the existing identity step on it as it is (`groupidentity.js` only
       needs the owner's row with no identity, and a call from the owner's site). It needs **one passkey prompt** (as
       making a group does), so it's a button, "Bring Walkers over to afterwrd 2", not something done quietly.
     - **Members:** joining today comes only through an invite link. Old members need a re-join call on the group's
       site (`POST /_group/rejoin`, signed, taken only from an old member's address, for the 30 days), their old row
       taken over by their signed `join` (marked as from before, `group_members.before`). Their own site does it at
       their next visit, signed by their browser with no prompt. The owner's browser approves them at its next visit
       (as an approve the owner signs today), so nobody re-asks. Old admins come back as members.
     - **Posts and comments (the history):** as 10c, from each writer's `group_mine`, in two rounds: a post's writer
       re-signs it (with its photos, already on the group's site, and a poll or event), then the comments on it are
       re-signed by theirs; each post frozen until its comments are in. A post whose writer never comes back goes, with
       its comments. Group posts aren't in one ordered list, so the group itself isn't frozen.
     - **Tests:** a new upgrade suite with a 0.58.2 group Worker beside three 0.58.2 sites, all updated, which the test
       scripts can't run yet.
     - **Size:** the identity and members together are about a third of it; the history is the rest, about as much as
       10b and 10c together.
     - **Questions for Ste:**
       1. **Recommended: the group and its members, not its history.** The owner brings the group over with one tap,
          its members re-join and are approved on their next visits, and it carries on at the same address with the
          same name. Its posts and comments from before stay as now (each member sees their own, read-only, and has
          them in Download everything) until the clear-out. Or: the history too, as above.
       2. **Commits:** one for 10d.
     - **Ste, 22 Nov: migrate everything.** Two commits: **10d** the group and its members (the owner's tap, re-joining
       accepted from old members by their site's address, the owner's browser approving them, and the new upgrade suite
       with an old group); **10e** its history (posts, then comments, with polls, events, photos and called-off dates).
       The clear-out becomes **10f**.
     **10c committed 452722e (22 Nov).**
     **10d progress (22 Nov, built, not committed):**
     - **The owner's tap:** an old group's page offers "Bring Book club over to afterwrd 2" (the owner's only), which
       runs the identity step new groups use (`groupidentity.js`, unchanged but for two things: the group's site moves
       the members it had to `group_members_before`, migration 0048, so they aren't members of the signed group, count
       toward its cap or show as waiting; the owner's site notes `groups.brought_at` for a group made before the
       update). Home says "Book club is from before afterwrd 2. Bring it over, so its members can carry on there."
     - **Re-joining (`src/beforegroups.js`):** the group's site answers `POST /_group/rejoin/point` and `/_group/rejoin`
       only to an old member's address (signed calls: `siteCalling`), for 30 days from when it came over, and takes the
       `join` through `takeJoin`, as an invite link's. A member's site, at their next visit (`/_admin/before` →
       `nextRejoin`, a few groups a visit, each hourly), finds the group's identity at its address, gets the point, and
       their browser signs the `join` with no prompt; `sendRejoin` passes it on (`groupjoin.js relaySent`) and ties the
       group to its identity, so it's an ordinary signed group from then on.
     - **Letting them back in:** the group's members list for admins marks a waiting re-join `afterwrd:before`; the owner's
       site (`nextApprovals`, every 10 minutes for the 30 days) offers those to the browser, which signs an `approve`
       each through the same `/_groups/<id>/point` and `/records` the approve button uses. Old admins come back as members.
     - **Tests:** new suite `crossover.mjs` (`npm run test:e2e -- crossover v0.58.2`: three sites and a group's Worker on
       the old release, then on this code; not in the default run, like `upgrade`): the group waits until its owner brings
       it over, one passkey prompt, old members kept apart, a stranger refused, Bob re-joins at his next visit and is let
       in as a member at Ann's, Cat refused once her 30 days are up and taken in time, Bob's page is a signed group's and
       he can post, Home stops offering.
     **10d committed 5fab385 (22 Nov).** (Also: the test helper `objectFile` waits for a busy database, a flake seen once
     in friendchecks.)
     - **10e in detail (22 Nov; not built: three questions for Ste at the end).** An old group's posts and comments come
       over the way 10b and 10c brought a person's: **each is re-signed by its writer, from their own copy
       (`group_mine`)**, and the group's site takes it only if it matches its own row. Two rounds: a post first, then
       the comments on it, which need its new id.
       - **What there is:**
         - **On the group's site**, untouched since 6e: `group_posts` (writer's address, words, time, mentions),
           `group_photos` (each photo's hash, size and shape; the files are already in the group's media store),
           `group_polls` (with `closed_at` if closed by hand), `group_events` (with `rrule`, `cancelled_at`),
           `group_event_skips` (called-off dates), `group_comments`, and votes, answers and earlier words.
         - **On each writer's site:** `group_mine`: kind, the post's number there, its own number, words as last
           edited, a post's photo hashes in order, its poll (options, multiple, closes) and event (with `rrule`), and the
           time it was sent. **It doesn't have:** photos' sizes and shapes, mentions, when a poll was closed by hand,
           whether an event or one of its dates was called off. Only the group kept those.
       - **Who may bring words over:** anyone with words on the group's site, by their site's address and a signed
         site call (as 10d's re-join), for the 30 days from when the group came over. Re-joining isn't needed first
         (see question 2).
       - **Round 1: posts.**
         - The writer's site asks the group (`POST /_group/before`, `{ask: [{kind, id}…], all}`, up to 500 a call,
           three groups a visit, hourly while any says "later"). It finds them from `group_mine` by `site`, and asks only
           once the group has an identity at its address. As in 10c, the writer's rows that its copy doesn't have are
           declined (`all`).
         - **The group answers each post** with exactly what its item will say: words, each photo's content (from
           `group_photos`), the poll, the event, and its own time. Each comment gets "later" (its post isn't an item
           yet), its new item and list point, or "gone".
         - **The writer's site checks the offer against its copy:** the same words, the same photo hashes in order, the
           same poll options and event, the group's time within a day of its own. Anything else and it doesn't sign;
           the post is left behind. The things only the group kept are taken on the group's word, since they can only
           make a post more closed (see question 1): a poll closing earlier (between when it was asked and now), or an
           event or some of its dates called off.
         - **The writer's browser signs it** on their next visit, with no prompt, through the same job as 10b
           (`bringover.js`, `/_admin/before`): each photo as an item, the post with `before`, and a dated `calloff` for
           each called-off date. Their site sends these to the group with its delegation and signed name.
         - **The group takes it only if it's exactly what it offered** (as 10b's `mismatch`), through the code
           `newPost` uses, split out so both share it. Bringing over skips the posting limits, the "still to come" rule
           for events, @here and notes. The item's time is when it was first written, so the group's pages put it in
           order. Then:
           - its photos' `group_photos` rows become `media` rows for the new photo items, so the files stay;
           - `brought` notes `gpost-<n>` → the item, so old links (`/groups/3/posts/123`) lead to it;
           - its poll, votes, event, answers, skips and earlier words go;
           - if anyone commented on it, its `group_comments` wait in `before_comments`, and the item is frozen
             (`items.before_until`) until they're in, or the group's 30 days are up.
         - The writer's site keeps the post in `sent` (held, so step 7 checks it), and its `group_mine` row goes.
       - **Round 2: comments,** exactly as 10c. The group answers with each comment's new item, list point and until
         when. The writer's browser signs its set for that item as a chain: from nothing, or from their own post if it
         was theirs. The group holds them aside, builds the item in the order they were written once none is waiting
         (or at the 30 days), drops the rest, and the item takes new records. `buildDue` and `buildIfDue` run from
         members' pulls and reads here, since a group's site has no Home.
       - **What doesn't come:**
         - **a post whose writer never brings it over**, and so every comment on it;
         - comments their writers don't bring over by the 30 days;
         - votes and event answers (as before);
         - mentions and @here. The words still say "@Ann", but nobody's told, and it isn't highlighted. 10c doesn't
           carry them on comments either, and `group_mine` never kept them.
       - **What people see:**
         - **The group's page,** for the 30 days: "Posts from before afterwrd 2 come back as the people who wrote them
           bring them over, until 21 December."
         - **Posts** appear as they come, dated when first written, in their place in the feed. Members' copies are
           dated by `writtenAt`, not when taken (`groupcopies.js` `keepCopy`, line ~272).
         - **A frozen post** shows the same line as a friend's ("Comments from before afterwrd 2 are being brought over
           here until…") in place of the comment box. That means the group's summaries carry `before_until`, and the
           group's copies keep it, as friends' copies do.
         - **The writer's Home** gets one more line in the same job: "Bringing what you wrote in Book club before afterwrd
           2 over, signed on this device…"
       - **New tables and columns (migration 0049):**
         - **writer's side:** `group_mine` gains the group's answer, as `comments_elsewhere` did in 10c: `item`,
           `host_at`, `seen`, `prev`, `until`, `asked_at`, and `offer` (a post's checked content, ready to sign);
         - **group's side:** nothing new. `brought` and `before_comments` are reused: comment ids come from
           `group_comments`, and a group's site has no `comments` of its own.
       - **Tampering to test:**
         - the group offering words Bob's copy doesn't have, or a different photo (his site won't sign);
         - Bob sending a post or comment the group never had, or with different words or time (refused, and declined);
         - a stranger with no words there (refused);
         - Cat's comment on Bob's post, where Cat never comes back (dropped at the 30 days, and Bob's post opens).
       - **Tests:** `crossover.mjs` grows. On v0.58.2:
         - Ann (owner) posts a photo and a poll, and closes the poll by hand;
         - Bob adds a repeating event and calls one date off;
         - Ann and Bob comment on each other's posts;
         - Cat posts, and Bob comments on it.

         Then everyone but Cat updates. Expected:
         - Ann's and Bob's posts come back in order, dated as written, with the photo at its address, the poll closed,
           and the date called off;
         - their comments come back in order;
         - Cat's post, and Bob's comment on it, go at the end of the window;
         - the old rows are gone on both sides, and an old link to a post redirects.
       - **Size:** about as much as 10b and 10c together. Most of it is the group's side of round 1 (offering, checking,
         taking a post with photos, poll and event), and the test.
       - **Questions for Ste:**
         1. **What only the group kept** (a poll closed by hand; an event, or some of its dates, called off).
            Recommended: the writer signs it with their post, on the group's word. It can only make a post more
            closed, and it's done in one go even if the owner never visits. Or: the group's owner's browser signs the
            calling off afterwards, as the group's own word. That takes another round on the owner's visits, and a
            whole event called off by its writer would show as the owner's doing.
         2. **Words by people no longer in the group** (they left, or were removed, before afterwrd 2). Recommended:
            they come over too, if their writer brings them, as afterwrd 1 kept them after someone left. Or: only from
            those who were members when the group came over (`group_members_before`).
         3. **Commits:** one for 10e, after the full suite, upgrade v0.58.2 and crossover v0.58.2 are green.
     **10e progress (22 Nov; Ste chose all three recommendations). Committed decab87 (23 Nov).**
     - **The group's site (`src/beforehistory.js`):** `POST /_group/before` (a signed site call, for 30 days from
       `settings.group_brought_at`, set when the group came over; only from an address with words there). It offers each
       post exactly as its item will say (`prepare`), and takes it only if that's what came back signed (`postTrouble`),
       through `takeGroupPost`, split out of `newPost` (`groupposts.js`), which both now use. Called-off dates come as the
       writer's `calloff`s, each starting its date's list. Comments work as in 10c (`commentsTrouble`, `keepSigned`, and
       `build` with the group's rules, removing `group_comments`). `buildDue` and `buildIfDue` run on members' pulls
       and reads. `GET /_p/items?old=<n>` gives what an old post became.
     - **The writer's site:** migration 0049 adds the group's answer to `group_mine`. `askGroups` asks three groups a
       visit, hourly, once each has an identity. `offerFits` checks an offer against the copy, and the job in
       `bringover.js` signs posts, then comments. Their rows go once sent, kept in `sent` (comments held, as in 10c).
     - **Pages:**
       - members' copies are dated as written (`groupPosts` paging too);
       - a frozen post shows the line in place of the comment box;
       - the group's page says "Posts from before afterwrd 2 come back as the people who wrote them bring them over"
         while the 30 days last (no date: a member's `brought_at` is when they re-joined, not when the group came
         over);
       - `/groups/<id>/posts/<n>` redirects to the post it became.
     - **Choices made while building (for Ste to check):**
       - **A post the writer's copy doesn't match** (the group changed it) is left behind, and at their site's next ask
         it isn't theirs any more, so the group drops it then, with its comments, rather than at the clear-out.
       - **A writer's site that hears the group's 30 days are over** (or that it has nothing of theirs) drops its copies
         for that group, since nothing more can come over.
       - **A poll closed by hand in the second it was asked** closes a second later, since a poll can't close at the
         moment it's asked. 10b had the same edge, now fixed there too.
       - **Photos in brought-over group posts aren't frozen:** groups never had comments on photos.
       - **Once a writer's last post there is sent,** their site asks again straight away, so their comments follow in
         the same visit.
     - **Tests:** `crossover.mjs` 39/39 (`npm run test:e2e -- crossover v0.58.2`). On 0.58.2: Ann posts a photo and a
       poll she closes, Bob a weekly event with a date called off and a second post, Cat a post, with five comments.
       After:
       - Bob's event comes over dated as written, the date still off;
       - his post changed on the group's site doesn't;
       - Ann's photo (a photo item, its file kept) and her poll (closed) come over, then her comments, including on her
         own post;
       - Bob's comment waits for her photo;
       - the frozen page has no comment box, the group page shows the line, copies are dated as written, the old link
         redirects;
       - Bob can't bring over Cat's post;
       - at the end of the 30 days, Ann's photo opens with Ann's comment then Bob's, Cat's left behind, and Bob's comment
         on Cat's never-brought post is dropped.

       **Not tested:** a former member bringing words over (it would need a fourth site).
     - **Then 10f, the clear-out:** old rows go after each site's 30 days (the owner's own never-brought posts stay theirs
       until they've been brought). Then `PROTOCOL.md`, an independent security review, and the release (2.0.0).
     - **10f in detail (23 Nov; not built: six questions for Ste at the end).** What's left in afterwrd 1's tables once
       a site's 30 days are up, what goes, and two gaps in 10b and 10c that the clear-out has to close first.
       - **What's left at the end of the 30 days, on a person's site.** afterwrd 2 writes none of these tables (only
         `move.js` touches `comments`, for a placeholder id), so everything in them is from before:
         - **the owner's posts that didn't come over** (`posts` with source `afterwrd`), with their photos' `media` rows,
           polls and votes, events, guests and answers, earlier words. There should be few: the job brings every post at
           the owner's next visit. What's left is an event still waiting for guests (it goes at the 30 days anyway), or
           one that failed to sign;
         - **comments on those posts,** and comments no post was brought for: on a photo that was only ever in an album
           (photo pages took comments, but 10c brings only those on photos in brought posts), or on a post the owner
           deleted on afterwrd 1. Everyone's, the owner's included, with their earlier words;
         - **the owner's copies of what they wrote elsewhere** (`comments_elsewhere`, `group_mine`, and their versions)
           that never came over: the host hasn't moved, or never brought the post, or the friend is an ex-friend;
         - **left-over `before_comments` rows** (see the first gap below).
         - **Not old, and staying:** `brought` (old links keep leading to the new posts, for good), `media` rows of
           photos brought over (now `item_id`), albums, the Facebook archive (`facebook_*`, and `posts`/`media`/`albums`
           with source `facebook`).
       - **What's left on an old group's site at the end of its 30 days** (from when its owner brought it over):
         `group_posts` nobody brought (their writer never moved, or their copy didn't match), with their `group_photos`
         and the files, polls, votes, events, skips, answers and versions; comments on them; `group_members_before`.
         A group its owner never brought over has no 30 days: it stays as it is (question 4).
       - **Gap 1: the 30 days start at the update, not at signing in.** `crossover_at` is set by migration 0046, so a
         site updated automatically overnight starts its 30 days then, though it can't reach anyone or sign anything
         until its owner signs in and sets up signing (10a). An owner who signs in on day 31 gets nothing from friends,
         and friends' comments on their posts never come. **Fix:** the 30 days start when signing is set up
         (`own_identity.created_at`), or at the update if that's later (question 1). `broughtUntil` changes; nothing
         else reads `crossover_at` for the window (`groupidentity.js` uses it only to tell an old group from a new one,
         and keeps doing so).
       - **Gap 2: a post brought over after the 30 days.** `handleBefore` puts its old comments in `before_comments`
         whatever the time, but doesn't freeze it (`frozen` is null by then), and `buildDue` only looks at frozen items.
         So its comments wait for ever, new comments can come first, and any that do come are added after them, out of
         order. **Fix:** after the 30 days, a post comes over with the owner's own comments on it (their browser signs
         those straight after, frozen for a day while it does), and nobody else's: those go at once.
       - **Gap 3: a friend's site never says its time is up.** A group's site answers 410 after its 30 days and the
         writer's site drops its copies for it (10e); `POST /_p/before` has no end, so a writer keeps asking about a
         post that will never come. **Fix:** after its 30 days, a person's site answers `/_p/before` with 410 too, and
         the writer's site drops its `comments_elsewhere` for that friend, as for groups.
       - **The clear-out on a person's site** (new `src/clearout.js`), once, at the end of the 30 days, run from where
         `buildDue` is (Home, and friends' pulls), in chunks of 500 rows a call so no one call is long, and marked done
         in `settings` (`before_cleared_at`):
         - first, `buildDue` for anything still frozen, so every waiting post gets what came;
         - **goes:** `comments` and `comment_versions` not on a post still here; `before_comments` (anything left is on a
           post whose time is up); `comments_elsewhere` and its versions for ex-friends (nothing more can come of them),
           and for friends whose sites have said their time is up;
         - **stays:** the owner's own posts that haven't come over, with what's on them (their own comments only, after
           gap 2's fix), still shown read-only in "Your posts from before" and brought over by the job whenever it can
           (question 2); copies waiting on a friend who hasn't moved yet (question 3).
         - Photo files: none go here, since the posts that have photos stay. A file goes only through
           `removeUnusedFiles`, which checks nothing else uses it.
       - **The clear-out on an old group's site,** once, at the end of its 30 days, run from members' pulls and reads
         (where `buildDue` runs now, since a group's site has no Home), in chunks, marked `before_cleared_at`:
         - `buildDue` first;
         - **goes:** every `group_*` row from before (posts, comments, photos, polls, votes, events, skips, answers,
           versions), `group_members_before`, and photo files no signed post uses (`removeUnusedFiles`, as closing a
           group does);
         - **stays:** `brought` (old links), `settings.group_brought_at` (so it keeps answering 410).
       - **What people see:**
         - **Home, while the 30 days last,** says until when, in the line it shows already: "Bringing what you wrote
           before afterwrd 2 over… Anything that hasn't come over by 23 December is left behind: Download everything
           keeps a copy until then." No other notice, nothing pushed.
         - **After:** nothing about it. "Your posts from before" shows only posts still to come, and goes when there are
           none. An old group's page in a member's list ("from before signing", their own words read-only) stays until
           the group comes over, or the writer's site hears it's too late.
         - **Download everything** has whatever's still there; nothing to change in `export.js`.
       - **Not in 10f:**
         - **Dropping the empty tables and the code that reads them** (the read-only views in `pages/routes.js`,
           `events.js`, `membership.js` and `views/groups.js`; `edits.js`; the old tables in `export.js` and `move.js`):
           a later release (question 5).
         - **An afterwrd 1 download imported after the update** (moving a site, `move.js`): its posts land in `posts`
           and the job brings them over as the owner's, alone, after gap 2's fix. Nothing to add.
       - **Tests:** `crossover.mjs` grows (`TEST_BEFORE_SECONDS` as now):
         - Ann's 30 days start when she sets up signing, not at the update (gap 1);
         - a post of Ann's held back until after her window comes over with her own comment and not Bob's (gap 2);
         - Bob's site gets 410 from Ann's after her window and drops its copies (gap 3); Cat, who never moves, keeps
           hers;
         - after the clear-out on Ann's site: a comment on an album photo is gone, the Facebook archive and albums are
           untouched, old links still redirect, Download everything has no old comments;
         - after the clear-out on the group's site: Cat's post never brought is gone with its photo file, a photo also in
           a brought post is kept, `group_members_before` is empty, old links redirect;
         - the clear-out runs once (a second pass changes nothing).
         - Then the full suite, `upgrade v0.58.2` and `crossover v0.58.2`.
       - **Size:** small next to 10e: one new module of about 150 lines, three small fixes in `before.js` and
         `beforehistory.js`, Home's line, and the tests.
       - **Questions for Ste:**
         1. **When the 30 days start.** Recommended: when signing is set up (the owner's first sign-in after the
            update), since until then the site can't reach anyone. Or: at the update, as now, so an owner who's slow to
            sign in loses friends' comments on their posts.
         2. **The owner's own posts still here at the end** (an event that waited, one that failed to sign).
            Recommended: they stay, read-only for them, and come over whenever the job can, with only their own
            comments. Or: they go with the rest.
         3. **The owner's copies of what they wrote on a friend's site that hasn't moved to afterwrd 2.** Recommended:
            kept until that friend moves (then they come over, in the friend's 30 days) or stops being a friend. They're
            small, and theirs. Or: dropped at the end of the owner's own 30 days.
         4. **An old group its owner never brings over.** Recommended: left as it is, with no deadline: Home offers
            "Bring Book club over" for the owner's 30 days, and after that only the group's page does. Its members keep
            their own words there, read-only, until it does. Or: after the owner's 30 days, Home asks them to bring it
            over or delete it.
         5. **Dropping the empty tables.** Recommended: in a later release, at least 60 days after 2.0.0, whose migration
            clears whatever's left first, and which takes out the code that reads them. Or: keep them for good (they
            cost nothing empty).
         6. **Commits:** one for 10f, after the full suite, `upgrade v0.58.2` and `crossover v0.58.2` are green.
     **10f progress (23 Nov; Ste chose all six recommendations). Committed 2dd4464 (23 Nov).**
     - **`src/clearout.js`:** `tidyBefore` (replaces `buildDue` on Home, friends' pulls and members' pulls) runs
       `buildDue`, then the clear-out once nothing frozen is past its time. Deletes go 500 rows a statement, 20 statements
       of a kind a call; what a call doesn't finish, the next does.
     - **The fixes:** `broughtUntil` counts from whichever is later, the update or signing set up; a post brought late is
       frozen a day for the owner's own comments, and others' go as it's taken; `/_p/before` answers 410 after the 30 days,
       and `askHosts` drops that friend's copies on a 410.
     - **Pages:** Home's line adds "Comments from before that haven't come over by 23 Dec 2026 are left behind: Download
       everything keeps a copy until then" while the owner's posts or comments are still coming. Home offers to bring an
       owned old group over only during the owner's 30 days.
     - **Choices made while building (for Ste to check):**
       - **Home's line talks about comments, not "anything":** the owner's own posts stay after the 30 days (question 2),
         so only comments are left behind.
       - **A person's site runs the clear-out daily after its 30 days, not once:** so a friend removed later has their
         copies cleared too (question 3's "or stops being a friend"). Each run is a few cheap deletes. A group's site
         runs it once: nothing from before can turn up there afterwards.
       - **Others' comments on the owner's leftover posts go at the clear-out,** not when the post comes over. The
         result is the same, whichever happens first.
     - **Tests:**
       - `feed.mjs` (Bob's site): taking things 30 days from signing set-up though it updated long ago, then 410; Ann's
         site dropping its copy; a late post coming over with Bob's comment and not Ann's; the clear-out (an album
         photo's comment, an ex-friend copy), with the Facebook archive, albums and `brought` untouched, and an old link
         still redirecting.
       - `crossover.mjs` (44/44): Cat's post now has a photo. After the group's 30 days, a member's pull clears everything
         from before, including Cat's photo file but not Ann's photo, and old links still redirect.
11. **`PROTOCOL.md`.**
   **11 in detail (23 Nov; not written: five questions for Ste at the end).** `PROTOCOL.md` (1,777 lines) still
   describes protocol 1 (afterwrd 0.20 to 0.58) throughout: bearer keys for each relationship, `/_peer/*`,
   `/_group/posts`, ActivityStreams-shaped Notes. None of that exists in afterwrd 2. Signed calls replace the keys,
   signed records in lists replace the objects, and items replace posts. So it's a rewrite, not an edit. It's the
   reference the security review (next) works from, so it comes first.
   - **Who it's for:** someone building a compatible site in another language, and the security reviewer. Every
     signed byte must be pinned down exactly enough that a second implementation would make the same fingerprints.
   - **What there is to describe** (from the code; each module's header comment already lists its calls):
     - **Signing basics** (`public/static/signed.js`): exact UTF-8 JSON bytes made once by the signer and never
       rebuilt; every signature over `afterwrd <kind> 2\n` + bytes; SHA-256 fingerprints in base64url; Ed25519 keys,
       and passkeys (P-256, WebAuthn) where an identity document or delegation is signed. The kinds: `identity`,
       `delegation`, `profile`, `record`, `head`, `receipt`, `audience`, `link`, `move`, `enrol`, `call`, `note`.
     - **Identity** (`identitychain.js`, `identities.js`, `keys.js`): the identity document chain at
       `/.well-known/afterwrd` (passkeys, the recovery key, the hosting key), the 7-day rule for slow changes,
       recovery, browser-key delegations (30 days), signed profiles (names), moving to a new address (`move`), and a
       group's identity owned by its creator.
     - **Signed calls** (`signedcalls.js`, `calls.js`): the RFC 9421 profile (`@method`, `@target-uri` checked
       against the receiver's own address, `afterwrd-from`, `content-digest`; `created` within 5 minutes; keyid; tag
       `afterwrd`), and how a receiver finds a caller's hosting key.
     - **Records:** the envelope (`kind`, `author`, `host`, `item`, `seen`, `prev`, `before`, `mentions`,
       `audience`, `key`, `role_at`, `date`…), and about twenty kinds: `item`, `comment`, `edit`, `delete`, `remove`,
       `vote`, `answer`, `close`, `calloff`, `change`, `join`, `approve`, `role`, `leave`, `end`, `here`… Each with
       who may sign it and what the host checks.
     - **Lists** (`lists.js`, `listhost.js`, `checks.js`): entries and running heads, signed heads, checkpoints,
       receipts, markers for removed and deleted records, pages, and how a reader checks what it's given (`seen`
       vouching, "doesn't add up").
     - **Items** (`items.js`, `itemkinds.js`, `calendar.js`): posts, photos, polls, events, repeating events' date
       lists (`<item>/<date>`), invited audiences (salted fingerprints), and what each friend may see.
     - **Between friends:** making friends (`/_connect/<token>` with `/info` and `/accept`, `/_connect/ask`,
       `POST /_p/introduce`), ending it (`POST /_p/disconnect`), reading (`GET /_p/items`, `/_p/items/<id>`,
       `/_p/people`, `/_p/profile`), writing (`POST /_p/records`), checking (`POST /_p/records/check`), photos
       (`GET /_p/photos/<sha256>` and per-friend links), and the shared Facebook archive (`/_p/posts`,
       `/_p/albums`).
     - **Notes** (`notes.js`, `outbox.js`): `POST /_p/notes` and its kinds (item, comment, mention, identity,
       delegation, head, move, closed, cancelled, here, gone…), mention receipts (`POST /_p/mention`), and delivery
       and retries.
     - **Groups** (`groups.js`, `groupidentity.js`, `groupmembers.js`, `groupjoin.js`, `groupposts.js`,
       `memberrules.js`): `GET /_group/ping`, `POST /_group/claim` and `/_group/identity`, invite links
       (`/_join/<token>`, `/info`, `/accept`), the members list and its rules, `/_p/items` and `/_p/records` on a
       group's site, `POST /_group/records`, the admin calls (`/_group/admin/*`), `POST /_member/removed`, notes
       from a group, and closing.
     - **Site checks** (`POST /_p/check-request`, `/check-token`, `/check-soon`, `/check-failed`, `/checked`).
     - **Limits** (`limits.js`, `allowances.js`): sizes, caps, serving allowances and what a refused call says.
     - **Bringing things over from afterwrd 1** (`POST /_p/before`, `/_group/before`, `/_group/rejoin` and
       `/rejoin/point`): only in 2.x, until the old tables go (question 2).
   - **The outline:**
     1. Goals and non-goals: what protocol 2 guarantees (nobody's words can be changed, dropped or reordered unseen;
        identities, not addresses), and what it doesn't (section 10, docs/threat-model.md).
     2. Conventions: transport, signed calls, errors, sizes and allowances, the version.
     3. Signing: bytes, domains, fingerprints, keys.
     4. Identity: documents, slow changes, recovery, delegations, profiles, moving.
     5. Records: the envelope, then each kind.
     6. Lists: heads, checkpoints, receipts, markers, pages, how a reader checks.
     7. Items: kinds, audiences, repeating dates.
     8. Friends: making friends, reading, writing, checking, photos, the archive.
     9. Notes.
     10. Groups.
     11. Site checks.
     12. Bringing things over from afterwrd 1 (2.x only).
     13. Security considerations.
     14. Versioning: why protocol 2 is a clean break, what a 0.58 site sees of a 2.0 one and the other way round.
     15. Prior art (Bluesky's AT Protocol, Secure Scuttlebutt, Certificate Transparency, Keybase sigchains, RFC 9421,
         WebAuthn), and how afterwrd differs.
     - Appendix: every call in one table, on a person's site and on a group's.
   - **How it's written:**
     - **From the code, section by section,** each checked against the module it describes. References name files and
       functions, not line numbers: protocol 1's `file:line` references had drifted within a week.
     - **Examples are real bytes** made by the code, not typed by hand.
     - **Then an independent check:** a fresh agent, given the code and the new `PROTOCOL.md` but not this
       conversation, lists every place they disagree. I fix them before it goes to you.
     - **README's protocol sentences:** "with a key for that one relationship" (line 40), photo links "which last…"
       (line 200), "a group's keys" (line 208), and anything else that describes protocol 1, fixed in the same commit.
       The rest of README for 2.0.0 (recovery code, bringing things over) comes with the release.
   - **Size:** about the same as protocol 1 (1,500 to 2,000 lines). A day's work at most, plus the check.
   - **Questions for Ste:**
     1. **Rewrite from scratch.** Recommended: yes. Protocol 1 isn't described any more, apart from one paragraph under
        Versioning pointing to `PROTOCOL.md` at tag v0.58.2. Or: keep protocol 1 as an appendix (another 1,700 lines
        describing something no site speaks once they've updated).
     2. **Bringing things over from afterwrd 1.** Recommended: in, as its own section marked "2.x only, goes with the
        old tables". It's live for every site's first 30 days, and the security review should see it. Or: left out,
        as temporary.
     3. **Test vectors.** Recommended: yes. A small script prints fixed-key examples (an identity document, a delegation,
        a record, a list's heads, a signed call) into `docs/protocol-vectors.json`, and a check in `keys.mjs` fails if
        the code ever makes different bytes. That's what lets someone prove a second implementation matches. Or: the
        examples in the text only.
     4. **docs/how-sites-talk.md** (the walkthroughs, untracked) describes afterwrd 1 too. Recommended: one line at
        the top saying so now, and a rewrite after the release. Or: rewrite it alongside, about half as much again.
     5. **Commits:** one, after the independent check, with `PROTOCOL.md`, the vectors and their check, and README's
        protocol sentences. The full suite isn't needed for docs, but `keys.mjs` runs for the vectors.
   - **Ste's answers (23 Nov):** rewrite from scratch, with no mention of the old protocol or of bringing things over
     (so no pointer to v0.58.2 and no bring-over section); one commit. No test vectors for now: examples in the text
     are real output from the code.
   - **11 progress.** Drafted section by section from the code by seven agents, assembled and edited, then checked by
     three fresh agents against the code. `GET /_group/ping` now says protocol 2 (`src/signed/sites.js` `PROTOCOL` and the
     unused `KEY_RE` removed; groups.js takes `PROTOCOL` from signed.js). README's protocol sentences fixed.
   - **Found while writing it** (left out of `PROTOCOL.md`, which is public; for the security review, step 12):
     1. **Identity first-seen before checking** (`identities.js` `learnIdentity`: `seenTimes` runs before `cleanest`).
        A friend's or group's site can hand a reader an unsigned document with predictable bytes, starting its 7 days
        early; signed later with a stolen passkey, the change is already in effect there. Fix: note first-seen only
        for documents that read cleanly. Confirmed by reading.
     2. **Photo links on friends' items aren't checked** (`friendcopies.js` `keepCopy`, `signedNow`): `src` may be any
        http(s) URL and `thumbSrc` isn't checked at all, and `thumbSrc` goes into a `style` attribute. Groups and the
        archive use `facebookfriends.js` `signedLink`; friends' items should too. Found by two agents independently.
     3. **`/_connect/ask` counts and looks up before the signature** (`connect.js` `ask`): the per-origin count uses
        the unsigned `Afterwrd-From`, so anyone can use up an origin's asks; it can also make the site call a group.
     4. **A demoted admin breaks the post's list for readers** (`groupposts.js` `roleProofs` sends the owner's
        newest `role`): their earlier removals and call-offs then fail as unexpected. Readers also take the group's
        word on `role_at`.
     5. **A join request dropped after 7 days** (`WAITING_SECONDS`) stays "waiting" on the signed list: that person
        can't join again, can't leave, and no admin can see them.
     6. **Profiles can be rolled back** (`identities.js` `checkProfile` users don't compare `at`).
     7. **`GET /_p/profile` skips the friend gate**: its 403/401 tell whether an address is a friend; no allowance;
        not bound to the connection's identity; nothing calls it (remove it?).
     8. **`gone` in `GET /_p/items` isn't filtered by audience**: uninvited friends learn deleted events' ids.
     9. **`checkList` takes the owner from the host** on a first read, unchecked against entry 1's author.
     10. **The audience salt is thrown away** after `guestsFor` (the `audienceOf` comment says the host keeps it).
     11. Smaller: an item note can go over 64 KB (413, never retried); 5,000 characters plus 20 photos can go over the
         16 KiB content cap ("signature didn't check"); readers apply at most 60 of an item's records but the owner's
         changes aren't capped; `delete` refused after `close`; a full members list (20,000) can't `close` or `leave`;
         `GET /_p/items/<group id>` returns the members list (dead guard); `GET /_group/members` sends the whole
         signed list every time, unread; `/_p/introduce`'s 403 says it the wrong way round; `check-failed`'s comments
         say `problems` (code: `found`); `checks.js` "TODO before release" on audit-log names; `hostingKeyFor` never
         re-fetches after a bad signature; an oversized 2xx reply becomes `{}`; automatic checks read
         `workers/subdomain` with `workers-scripts.content_read` only, which may not be enough (would report
         `account` every time: test it).
     12. **Unknown `/_p/` paths answer 401 on a person's site** (they fall through to sign-in: `POST` 401 "Not
         signed in", `GET` 302), and a friend reads 401 as "removed you". Any new call added in 2.x would make an
         older friend's site look like it had removed the caller. Answer 404 for unknown `/_p/…` before 2.0.0.
     13. `checkPasskeyProof` accepts `crossOrigin: true` assertions (simplewebauthn checks it only with `topOrigin`).
         The origin must still be the passkey's own, so low risk; refuse it explicitly?
     14. Some identity changes spend the nonce before checking the proof (`changeFinish`, `browserFinish`,
         `joinFinish`): a failed prompt means starting again. Harmless.
   - **Fixed (23 Nov, Ste: "fix those first"),** all but two:
     - 1: first-seen noted only for documents that read cleanly (`identities.js` `seenTimes`/`noteSeen`, and moving).
     - 2: photo links kept only if exactly the host's own (`friendcopies.js` `signedNow`, with `signedLink`), for
       friends' and groups' posts alike.
     - 3: `/_connect/ask` checks the signature before counting.
     - 4: `roles` sends the owner's newest record making someone admin.
     - 5: someone waiting may ask again; the new join replaces the old (`memberrules.js`, shared with readers).
     - 6: a profile is kept only if newer (`identities.js` `keepNewerProfile`, everywhere one is kept).
     - 7: `GET /_p/profile` removed; friends get the profile with posts and when making friends.
     - 8: deleted invite-only events go only to their guests' `gone` (migration 0050, `lists.invited`).
     - 9: an item's first record must be by the list's owner (`lists.js` `Rules.refuse`, readers too).
     - 10: the comment corrected (the salt isn't kept; nothing needs it).
     - 11: item notes trimmed to fit 64 KiB (or not sent); a post too long to sign says so in the browser; readers
       take an item's newest 60 records; `delete` allowed after `close`; a full members list still takes `leave`,
       `remove` and `close` (up to 2,000 more); the members-list guard fixed; `GET /_group/members` without the signed
       list; `/_p/introduce`'s message; `check-failed` comments; a bad signature looks the identity up again (at
       most every 10 minutes); an oversized reply counts as no answer; identity replies read only up to their cap.
     - 12: unknown `/_p/…` paths answer 404. 13: cross-origin passkey proofs refused.
     - Not changed: 14 (spending the nonce first is the safer order); the two that need a real Cloudflare account
       (`checks.js` audit-log names, the `workers/subdomain` scope) wait for the security review (its question 6).
     - Tests: the full suite, upgrade and crossover from v0.58.2; new checks in `lists.mjs` (owner of a list, delete
       after close, asking again while waiting), `keys.mjs` (framed passkey) and `feed.mjs` (404 for unknown calls,
       the profile with posts).
12. **Security review.** **12 in detail (23 Nov; not started: six questions for Ste at the end).** The last gate before
   2.0.0. Earlier reviews looked at a design (20 Nov) or one step at a time. This one looks at afterwrd 2 as it will
   ship, whole, against `PROTOCOL.md` and docs/threat-model.md, by reviewers who haven't seen how it was built.
   - **What's reviewed** (everything a 2.0.0 site runs or trusts):
     1. **Signing and identity:** `public/static/signed.js`, `records.js`, `browserkey.js`, `passkey.js`;
        `src/signed/identitychain.js`, `identities.js`, `keys.js`, `movein.js`, `recover.js`, `auth.js` (passkeys, sessions).
     2. **Records and lists:** `records.js`, `lists.js`, `listhost.js`, `memberrules.js`, `itemkinds.js`, `threads.js`.
     3. **Between friends:** `signedcalls.js`, `calls.js`, `connect.js`, `friendhost.js`, `friendcalls.js`,
        `friendcopies.js`, `facebookfriends.js`, `share.js`, `blocks.js`, `sentchecks.js`, `names.js`.
     4. **Notes:** `notes.js`, `outbox.js`, `receipts.js`, `mentions.js`, `buzz.js`, `push.js`, `webpush.js`.
     5. **Groups:** `groups.js`, `groupidentity.js`, `groupmembers.js`, `groupjoin.js`, `groupposts.js`,
        `groupcopies.js`, `membership.js`, `groupsites.js`.
     6. **The owner's own site as a web app:** XSS in every page that shows someone else's words, names or links
        (views/, ui/, the CSP), CSRF and `safeNext`, sessions and cookies, uploads and the media store, import,
        Download everything and moving a site, `live.js`, the service worker.
     7. **Bringing things over** (`before.js`, `beforegroups.js`, `beforehistory.js`, `clearout.js`): not in
        `PROTOCOL.md`, but live on every site for its first 30 days, and it signs on the owner's behalf with nothing to
        tap.
     8. **Releases, updates and checks:** `releases.js`, `auto.js`, `update.js`, `deploy.js`, `cloudflare.js`,
        `static.js`, `checks.js`, `friendchecks.js`, `scripts/sign.mjs`, the installer (`central/`, `installer/`), the
        vault.
     9. **The free plan:** allowances, caps, list sizes, anything a stranger, friend or member can make expensive.
     10. **Self-hosting:** `selfhost/` (router, the own-address rule, the database object, Docker).
   - **How** (my recommendation, question 2): one reviewer per area above, each given only the code, `PROTOCOL.md`
     and docs/threat-model.md, and asked for findings with a concrete attack: who, what they send, what they get.
     Every finding then goes to a second, separate agent whose job is to break it: reproduce it against local test
     sites with a script (the e2e setup), or show why it can't happen. Only reproduced or clearly argued findings reach
     you, ranked:
     - **critical:** someone can sign as another person, read what isn't shared with them, or take over a site;
     - **high:** a host or stranger can change, hide or invent words unseen, or put a site out of action cheaply;
     - **medium:** a guarantee is weaker than `PROTOCOL.md` says, or a leak of metadata;
     - **low:** hardening, defence in depth, wording.
     Then a last pass over the threat model, T1 to T58, ticking off which are handled, by what, and which are accepted.
   - **Also:** `npm audit` and a look at the three runtime dependencies (`@simplewebauthn/server` above all); the
     fixes from step 11's list checked again by someone who didn't write them; and the two things only a real
     Cloudflare account can answer (question 6): the audit-log entry names in `checks.js` `expected` (its "TODO before
     release"), and whether automatic checks can read `workers/subdomain` with only `workers-scripts.content_read`.
   - **Fixing:** each confirmed critical, high or medium finding fixed with a test that fails without the fix (in
     `forged.mjs`, `security.mjs` or the suite it belongs to), in commits that describe the fix plainly without spelling
     out the attack until sites have updated. Then one more review of just the fixes.
   - **Size:** 10 reviewers and one verifier per finding: likely 20 to 40 agents, run as a workflow (you'd need to
     say "use a workflow"; it's more tokens than anything so far in afterwrd 2). A day or two, including fixes.
   - **Questions for Ste:**
     1. **Scope.** Recommended: all ten areas, including bringing things over and the installer. Or: the signed
        protocol only (areas 1 to 5 and 9), quicker, leaving web and release security to the earlier reviews.
     2. **How.** Recommended: a workflow, one reviewer per area plus a verifier per finding. Or: three or four broader
        reviewers one after another, cheaper but shallower, and more likely to miss what sits between two areas.
     3. **Reproduce before reporting.** Recommended: yes, every finding scripted against local sites or argued
        through the code by a second agent. Or: reviewers' findings straight to you, faster, with more false alarms.
     4. **Where findings live.** Recommended: docs/security-review.md, untracked like this document, until each is
        fixed and released; commit messages say what changed, not how to exploit it. Or: private GitHub security
        advisories, one per finding.
     5. **What blocks 2.0.0.** Recommended: no open critical or high; mediums fixed or written down as accepted in
        `PROTOCOL.md` section 12; lows can wait. Or: everything fixed first.
     6. **The two Cloudflare questions.** Recommended: tested in a throwaway Cloudflare account that isn't yours (never
        your personal one), with one check run by link against a test site there. Or: leave the audit-log names and
        the scope as they are, and fix them if friends' checks report wrongly after release.
   - **Ste's answers (23 Nov):** (1) all ten areas; (2) **not** a workflow: four broader reviewers instead
     (A signing, identity, records and lists; B friends, notes and groups; C the site as a web app and bringing things
     over; D releases, updates, checks, installer and self-hosting), each also looking at what can be made expensive
     in its own area (area 9), then one verifier per reviewer's findings; (3) reproduce or argue through before
     reporting; (4) findings in docs/security-review.md, untracked; (5) 2.0.0 blocked by open critical or high,
     mediums fixed or accepted in `PROTOCOL.md` section 12; (6) the two Cloudflare questions tested in a throwaway
     account that isn't Ste's personal one.
