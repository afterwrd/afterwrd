# The site's database in its own object

> *A record of why the design is as it is, not a specification. `PROTOCOL.md` is the specification; where this differs from it or from the code, those win.*

17 Nov 2026. Each site's database moves out of D1 and into the site's own Durable Object, and its pages are built
there, next to the data. Why: docs/speed-and-scale-plan.md, "Deep dive" and "The 'site in an object' prototype".

- **Measured on Cloudflare:**
  - Home 72–111 ms against 297–381 ms; a post 92 ms against 267 ms.
  - The first visit after a quiet spell is about 0.3 s, no slower than now.
  - Pages are no longer held to the free plan's 10 ms of CPU: objects get 30 s.
- Ste agreed on 17 Nov. Moving data isn't a worry: the network has a handful of real posts, and Facebook archives can
  be imported again.

## The design

- **One object holds the site.** It's an Outbox object named `site`. That avoids a new kind of object, which updates
  can't install carefully (scripts/release.mjs).
  - It keeps the site's tables in its own SQLite.
  - It answers every request with app.js, its env.DB being that SQLite (src/base/sqlite.js `local`).
- **The Worker is a thin front door** (index.js). It hands each request to the object, with the visitor's time zone
  in a header it always sets itself. Updates and the daily run are answered in the Worker instead, because switching
  versions restarts every object.
- **The other objects reach the database through the site object** (`remote`, one call per statement or batch). The
  outbox and the vault are other Outbox objects; the media stores don't use the database.
- **Self-hosting is the same.** Its site object is the same Outbox `site`, and its tools (owner, recover) reach the
  database through it, in place of today's separate Database object.
- **A group's Worker is the same, with its own `site` object.**

## After the security review (17 Nov)

An independent review found these, all fixed before release:

1. **A rolled-back update could later bring back deleted data.** If an update to A had failed its health check, the
   old version would have switched back and carried on with D1. A passkey removed there, say, would come back with the
   next move. **Fix:** the copy first adds a row (`moved_to_the_site_object`) to the old database's list of migrations.
   No older version knows that row, so an older version sees a newer database and shows "being updated", and updates
   don't switch back past it. The mark isn't copied into the object.
2. **Updates ran inside the object that switching versions restarts,** so the health check and switching back would
   die half-way. **Fix:** `/_admin/update/*`, `/_auto/*` and the daily run are answered in the Worker (index.js), with
   the database reached through the object.
3. **An older version's writes in its last seconds** could be lost, and their ids reused. **Fix:** counters carry on
   1,000 past the old database's.
4. **The copy's limit counted rows, not index entries.** It's now 40,000 rows.
5. **The whole request.cf in a header** would fail for a visitor from somewhere whose name isn't in Latin-1. **Fix:**
   only the time zone goes (`Afterwrd-Zone`), which is all the site uses.
6. Smaller: `query()` and `ready()` only work in the `site` object; the "moving" page has the usual security headers;
   a failed migration shows its own page, not "moving". Whole numbers are written exactly past 2^53 and never run
   into a word. The copy escapes `_` in its LIKEs and quotes table names.

## Release A: the data moves, and nothing else has to

1. **One database layer** (src/base/sqlite.js) for Cloudflare and self-hosting. selfhost/d1.js goes, apart from what the
   copy reads from.
   - Whole numbers are written into the SQL as literals, safely: they're only ever digits. The object's SQLite binds
     every number as a decimal (`5.0`, and in a text column `"5.0"`) and won't take BigInt. D1 stores them as
     integers.
2. **Every request goes to the site object.** There's no switch any more.
3. **The one-off copy,** the first time the object finds its own database empty while the old one has a site in it.
   The old one is the D1 binding on Cloudflare, or the Database object when self-hosted.
   - It runs while other requests wait (`blockConcurrencyWhile`), so nothing can change while it copies.
   - Every table, its indexes and `sqlite_sequence` are copied, in rowid order and in chunks. Its progress is kept in
     the object, so a copy cut short carries on with the next request. Until it's finished, requests get "This site
     is moving to faster storage. Try again in a minute."
   - The site's own tables go first, then the Facebook archive. If the archive can't be copied (too big for a day's
     writes, say), the site carries on without it and says so on Home: import it again.
   - The old database is left as it was, a safety copy, apart from the moved mark (above).
4. **The first request after an update** makes the tables before answering, so it can't fail half-made (the
   prototype's one 500).
5. **Tests:** the whole suite runs on the object (the helpers read its SQLite file). An upgrade test checks that a
   0.56.0 site's data, friends, groups and photos all arrive, and that a group's Worker moves the same way.
6. **A security review** of:
   - the new header;
   - the object answering everything;
   - the copy, which only runs from its own data and only once.

What stays as it is in A: installs still make a D1 database (unused) and updates keep the binding. Friends' checks
still expect it, and automatic updates still require it. So no older site sees anything unusual.

## Release B: D1 goes

- Installs and new groups stop making a D1 database. Updates stop requiring one (auto.js, update.js
  `existingDatabase`).
- Friends' checks stop expecting `d1 DB` (checks.js BINDINGS, and the shared-database check). Before that, a site
  without one would be reported as wrong to friends on older versions, so B needs most friends updated first.
- **Groups:** no new D1 databases, so the limit of about 9 groups per account goes.
- **Imports carry on the next day** when they reach the 100,000 writes a day. These are now shared with photos.
- **A Restore button** for the object's 30-day point-in-time recovery, if it turns out to be on the free plan.
- Deleting each site's old D1 database, once people have been on B for a while (through Connect, with the owner's yes).

## Free-plan limits (read 17 Nov)

Durable Objects, per account per day:
- 100,000 requests;
- 13,000 GB-s of active time (about 28 hours);
- 5M rows read and 100k written;
- 5 GB of storage, with 1 GB per object.

Writes and storage are shared with photos. One person's site sits far inside all of them. Details in
docs/speed-and-scale-plan.md.
