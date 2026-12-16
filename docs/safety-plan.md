# Safety plan

> *A record of why the design is as it is, not a specification. `PROTOCOL.md` is the specification; where this differs from it or from the code, those win.*

25 Nov 2026. Ste's ask: make afterwrd a safe place, designed in before people start using it rather than bolted on
later. Steps 1 to 5 are built (branch `safety`, 25 Nov); holding new members' first post was left out. Threat numbers like "T22" refer to docs/threat-model.md.

## 0. Where we are

afterwrd's design already does most of the prevention:
- only friends see your posts;
- groups are invite-only, and an admin approves each join;
- strangers can't contact you, there's no public discovery and no resharing;
- there are no like counts;
- everything is signed, so nobody can be impersonated or have their words changed.

Already built:
- **Block,** quiet and by key (blocks.js, T22).
- **Group admins remove** posts, comments and members, openly ("removed by Ann").
- **Caps per writer** on records, notices and mentions (8b), and @here limits.

What's missing:
- **Tools for the person on the receiving end.** You can't remove a comment on your own post. The protocol allows it
  (`remove` and `close` are host kinds, recordcheck.js), but own posts' threads are drawn without `moderate`
  (views/items.js:159), so only Block is offered.
- **No way to flag anything.** In a group, admins have to see everything themselves.
- **Nowhere to turn** for what nobody inside afterwrd can fix: illegal images, threats, someone in crisis.

## 1. Principles

1. **Whoever owns a space looks after it.** You look after your own posts' comments, a group's admins look after the
   group, and everyone decides what they see. There's no central moderator and no central report button. "How it
   works" says so plainly.
2. **Prevention comes first.** The defaults above are safety rules, like the security invariants. Public discovery,
   resharing beyond a post's audience, and messages from strangers never come in without a safety review.
3. **Protecting yourself is quiet; removing things is open.** Block and mute are never told to the other person.
   Removals show who did them. Nothing quietly hides someone's words (that's why Instagram's "Restrict" doesn't fit).
4. **Removing really removes:** files, friends' copies and notices, not just the words on the page.
5. **Friends may only respond to your own things.** On a personal site, friends comment, vote and answer on the
   owner's posts, and nothing else. That's a safety rule, and it's probably what keeps personal sites outside the
   Online Safety Act (section 8). Each of these would break it: posting on someone's page, messages between people,
   comments that reply to other comments, photos in comments.
6. **Every plan gets a safety check** (section 7).

## 2. What Ste chose (25 Nov 2026)

**In:**
- Remove and comments off on your own posts.
- Tell the admins / Tell Ann.
- Mute.
- New members' first posts held in groups (the admin's choice per group). **Later left out** (3.4).
- A Getting help page.

**Reports:**
- **The reporter chooses** each time: "Let the admins see it was me", ticked by default. Unticked, the host checks
  and counts the report, then keeps no record of who sent it.
- **"Might be illegal" buzzes admins' phones.** Other reports wait quietly.

**Out:**
- **Holding comments for approval.** Holding everyone's is a burden and presumes guilt. Holding one person's waits
  for a real case: someone who can't be blocked because blocking a friend ends the friendship.
- **Sensitive (blurred) photos.** A switch to hide photos behind a warning tells people those photos are expected
  here, and plants the seed.
- **Automatic image scanning** of what people share with their friends. It means scanning private albums, it gets
  ordinary family photos wrong, and it would need a central service.
- **Shared blocklists.** They'd expose friend lists and make it easy for a crowd to block one person.

## 3. The first bundle

### 3.1 Remove and comments off on your own posts (T19, T25) — built 25 Nov, branch `safety`

- **Remove:** in the ⌄ menu on every comment on your own post or photo, beside Block. It's the `remove` the list rules
  already allow an item's owner (lists.js `Rules.actTrouble`), signed in the browser as in groups. Readers see "A
  comment was removed by Ann". The confirm text: "Remove this comment? Everyone who can see the post will see you
  removed it." No protocol change.
- **Comments off:** "Turn comments off" and "Turn comments on" in the post's ⌄ menu. Built as **the host's own setting**
  (`items.comments_off_at`, migration 0054), not a signed `close`:
  - `close` is one-way, and a reopening record would make friends' sites on older releases reject the whole thread as
    "unexpected" (lists.js) until they updated. A host may always refuse a record (T13), so nothing needs signing.
  - The host refuses new comments on the post and its photos from anyone but the post's writer, who can still have the
    last word ("Comments are turned off on this post."). Edits, deletes, votes and answers carry on.
  - `GET /_p/items/<id>` answers say `commentsOff: true`, so friends' pages show "Comments are turned off." in place
    of the box. Older sites show the box, and the refusal says why.
  - Turned off again, it keeps when it was first turned off.
- **Groups:** the group's site already refuses and says so (same code). Admins' switch for it comes with 3.4.
- **Found on the way:** a friend's site doubled the full stop on every refusal it passed on ("Couldn't send it: ….."),
  in both friendcopies.js and groupcopies.js. Fixed.
- **Tests:** new `safety` suite, 24 checks (Ann, Bob and Cat on three sites).

### 3.2 Mute — built 25 Nov, branch `safety`

- **One mute per person, by key,** as Block is (`mutes` table, migration 0055; src/friends/mutes.js). That covers group
  members who aren't friends, and holds if they move site. (The plan had a separate "mute in this group"; one mute is
  simpler and does both.)
- **Where:** "Mute Ann" in the ⌄ menu on a friend's post on Home, on their page (beside Remove friend), and on a
  member's post in a group. Unmute from their page, the group post's own page, or the new **Muted** list on Friends.
- **What it does:**
  - A muted friend's posts are left off Home.
  - A muted member's posts in a group fold to one line, "A post from Bob, whom you've muted. Show it", which opens
    the post in full.
- **What it doesn't change:** you stay friends (or both in the group); their page shows everything, with a line
  saying they're muted; their comments show as ever; and anything addressed to you still comes. Notifications only
  hold replies, mentions and event changes, all addressed to you, so they're unchanged.
- **Nobody is told,** and nothing is sent: it's local only.
- **Tests:** in the `safety` suite (now with a group's site): 12 more checks.

### 3.3 Tell the admins / Tell Ann (T25) — built 25 Nov, branch `safety`

What changed from the plan, and why:
- **No browser signature.** A report is a signed call from the reporter's site, `POST /_p/report` (PROTOCOL.md 8.15).
  It isn't a record anyone else reads, so the site's signature is proof enough, and there's no new record kind.
- **No per-phone switch** for "might be illegal": it's rare and serious, so it goes to every phone with notifications
  on, as event notices do. 3 a day per group at most, and the same for a person's own site.

As built (src/groupsite/reports.js, migration 0056, views/reports.js):
- **Where:** "Tell the admins" in the ⌄ menu on others' posts and comments in a group; "Tell Ann" on other people's
  comments on Ann's post (not Ann's own). It opens a short form: what's wrong (5 reasons), anything to add, and
  "Let the admins see it was me", ticked.
- **On the host:** the report is kept with a copy of what was said (kept 90 days after it's dealt with, even if its
  writer deletes it). Unticked, nothing there says who: the cap (10 a day, once per thing) is counted in the object's
  memory. A group sends its owner and admins a quiet `report` note.
- **For those running it:** a quiet notice (groups) or a line on Home (your own posts), and **Things to look at**
  (`/groups/<id>/reports`, `/reports`). It shows what was said, the reasons, notes, who raised it (or how many chose not
  to be named), with Go to it (where Remove is) and Leave it (with a word back). Removing the thing, or its writer from
  the group, deals with it automatically. Every admin sees who dealt with what, kept 30 days on the page.
- **For the reporter:** their site asks hourly what became of it, and says so quietly in Notifications ("The admins
  looked at what you raised, and removed it."). "Might be illegal" nobody's looked at after 3 days points them to
  Getting help.
- **Tests:** in the `safety` suite: named and unnamed, once only, the admins told, Things to look at, Leave it with a
  word, removal dealing with it, Tell Ann (not about Ann's own comment), the reporter hearing back, the late "where
  else to turn", and the person reported hearing nothing. 58 checks in all.

### 3.4 Groups — built 25 Nov, branch `safety` (first-post hold left out)

- **Removed stays removed** (built). An admin's removal of a member keeps their key (`group_removed`, migration 0057);
  a later ask to join, with any invite link, is refused: "You can't join this group." Leaving, or a turned-down
  request, doesn't count. Members & settings lists them under **Removed**, with **Let them ask again**.
- **Group rules** (built). A Rules box under the group's name and description (2,000 characters), shown on the group's
  pages ("The group's rules", folded) and on the page someone sees before asking to join: "By asking to join, you agree
  to them." This is the group owner's "terms" (section 8).
- **Remove and clear up** (built). Beside Remove on each member: removes them, then the group removes everything they
  wrote there with its own key (their posts whole, their comments one by one). Readers see "removed by the group".
  Anything reported about it is marked dealt with.
- **Removing really deletes photos.** groups.js already removes a removed post's files; still worth its own test.
- **New members' first post waits** — **left out** (Ste, 25 Nov). Holding a signed post or comment until an admin lets
  it through needed photos copied early, the writer's site taught that it's waiting, and care with 30-day signing; a
  "can post" flag was the lighter alternative. Not needed: admins already let each person in, and can now remove and
  clear up in one go.

### 3.5 Getting help — built 25 Nov, released in 2.2.0; folded into Help 25 Nov (branch `help`)

Now the **Staying safe** section of a general **Help** page (behind the owner's picture, and afterwrd.app/help/), between
**How afterwrd works** and **Something not working?** (bugs: update first, then hello@afterwrd.app or a GitHub issue;
security problems privately to security@afterwrd.app). Ste's choices, 25 Nov: email first, GitHub as an option; the
section called Staying safe; afterwrd.app shows the whole page.


- **Where:** `/help` on every site (behind the owner's picture: Getting help) and `afterwrd.app/help/`, linked from the
  install page and How it works. One copy of the words, src/views/help.js, used by both.
- **What:** sorted by what's happened: a child at risk (CEOP, the IWF, and the police on 101 for anything somewhere
  private like afterwrd, which the IWF can't see); intimate pictures shared without consent (Revenge Porn Helpline,
  StopNCII.org); bullying or harassment (National Bullying Helpline, the police, keep a screenshot first); harmful
  content elsewhere (Report Harmful Content); feeling low (Samaritans); and what you can do on afterwrd itself. Numbers
  are tappable on phones.
- **Checked** against each organisation's own website on 25 November 2026 (src/views/help.js `CHECKED`). Not checked
  from here, because police.uk refused automated reading: 101 and police.uk. **Ste checks those in a browser
  before release.** CEOP's reporting page was behind a bot check, so the page links to CEOP's home page. The National
  Bullying Helpline's two pages disagree on Saturday hours, so no hours are given.
- **No 999 section** (Ste, 25 Nov): people know what to do in an emergency; the police appear only where they add
  something (private content, harassment).
- "Tell the admins" isn't on it yet; it joins the "On afterwrd itself" list when it's built.

## 4. Between sites (PROTOCOL.md)

- **Comments off** (built): a host refuses comments while it's on, except from the item's writer, and says
  `commentsOff: true` in `GET /_p/items/<id>` (PROTOCOL.md 5.7, 6.9). Nothing signed.
- **`POST /_p/report`** (built): `{item, about, reason, note?, named}`, a signed call; answers `{id}`. And
  `POST /_p/reports/check` `{ids}` for outcomes (PROTOCOL.md 8.15).
- **`/_p/items?since`** answers from a host also carry `reports: [{id, outcome, word?}]` for ids the caller asks
  about.
- **Held records:** a host may answer a record with `{held: true}`. It isn't on the list until let through.
- **Joins:** refused for keys on the group's `removed` list.

## 5. Testing

Local multi-site e2e, as usual. A new suite, `safety`:
- **Own posts** (built, `safety` suite):
  - The owner removes a friend's comment, and a second friend sees "removed by Ann".
  - Comments off covers the post and its photo, refuses a comment from a page opened earlier, shows no box on
    friends' pages, still takes the owner's own; on again takes it.
- **Mute** (built): a muted friend's post leaves Home but stays on their page; their comments still show; Friends lists
  them, and Unmute brings their posts back. In a group, a muted member's post folds to a line and opens in full.
- **Reports:**
  - A named report reaches the group's admin page, and the reported member's site never hears of it.
  - An unnamed report: the group's database holds no reporter key, and the cap still holds at 10.
  - The reporter's site gets the outcome at its next pull.
  - "Might be illegal" sends one push to each admin, and the 3-a-day cap holds.
  - A reported comment deleted by its writer still shows in the report.
- **Groups:**
  - With the new-members switch on, a new member's first post is held, then let through.
  - A removed member's new `join` is refused, and lifting the block lets it through.
  - A removed post's photo files are gone from the group's storage.
  - Remove and clear up takes everything a member wrote.
- **Older sites:** a report to an older host gets the "needs updating" message.

## 6. Order of work

1. **Own posts:** Remove and comments off. Smallest, and it fixes a real gap.
2. **Mute.**
3. **Getting help.** Static, and needed by step 4's wording.
4. **Reports,** in groups first, then Tell Ann.
5. **Groups:** removed stays removed, rules, new members' posts held, remove and clear up.

Each can be released on its own. Steps 1 to 3 could go out together.

## 7. The safety check for every plan

Every plan in docs/ gets a short "Safety" section answering:
1. Who could misuse this, and against whom?
2. How does the person targeted stop it, without the other person knowing?
3. Does it reach anyone who isn't already a friend or member?
4. Can it buzz a phone or put something on someone's Home?
5. What's left behind after deleting, removing, unfriending or leaving?
6. Does it let friends add anything to a personal site beyond comments, votes and answers on the owner's things
   (principle 5)?

Added to docs/architecture.md beside the security rules.

## 8. The Online Safety Act (25 Nov 2026)

This is a reading, not legal advice. The Ofcom regulation checker's questions were worked through by hand; nothing
was submitted.
- **A personal site:** probably exempt under Schedule 1 paragraph 4, "limited functionality": users can only
  comment on, react to or vote on provider content. The provider is whoever controls who can use the service
  (s.226), so the site's owner, and their posts are provider content. Principle 5 keeps it that way.
- **A group:** a user-to-user service with no exemption. Its **owner is the provider** (s.226(3): individuals count
  where no organisation has control).
  - Ofcom's codes ask even small services for a written risk assessment, someone accountable, a way to deal with
    illegal content quickly, an easy way to report, and terms saying how users are protected. That's from memory,
    and needs checking against the current codes.
  - Reports (3.3), quick removal that really deletes files (3.4) and rules (3.4) are the software's side of that.
  - **Later:** a ready-made risk assessment a group's owner fills in, in plain words.
- **Children:** a group's owner may also need a children's access assessment. Every user needs their own Cloudflare
  account or server, which probably keeps children out in practice, but Ofcom only counts children as unable to
  access a service where there's "highly effective age assurance".
- **The project:** the code, afterwrd.app and the installer hold nobody's posts and decide nobody's access, so it
  isn't a provider.
- **Ofcom has no published position on decentralised networks.** It refused an FOI request on exactly that on
  2 July 2026.
- Get a lawyer's view before groups are used beyond family and friends.

## 9. Later

- **Hand a group on to another member** (T15), so a group with an absent owner still has someone moderating it.
- **Save as evidence:** download signed comments with a way to check them, for someone reporting harassment to the
  police.
- **"This isn't me":** a signed warning to your friends about a site pretending to be you.
- **Hold one person's comments** (section 2), if a real case needs it.
- **Matching known child abuse images in groups.** Find out whether Cloudflare's CSAM Scanning Tool can apply to a
  group's Worker on workers.dev, and if so tell group owners how to turn it on.
- **What Cloudflare's abuse process covers** for content on workers.dev, for the Getting help page.

## 10. The limit to say plainly

A determined person sharing something harmful on their own site, with their own friends, can't be stopped by
afterwrd, just as with email or a private WhatsApp group. The defences are:
- audiences are only people who chose to be friends;
- nothing can be reshared;
- the routes outside afterwrd: the police, the organisations on Getting help, and Cloudflare's own rules.

How it works says so, rather than implying otherwise.
