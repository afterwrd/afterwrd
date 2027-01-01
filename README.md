# afterwrd

A small, private social network with no company in the middle. You have your own site, your friends have theirs, and the
sites talk straight to each other. Share posts and photos, comment, plan events and run groups, and bring your Facebook
years along if you like.

- **Yours.** It runs in your own free Cloudflare account, or on your own server. Nobody else holds your data.
- **Private.** Only friends you've said yes to see what you post. Nothing is public.
- **Calm.** No adverts, no suggestions, no tracking. Your feed is your friends and groups, newest first.
- **Free.** No card, no terminal and no GitHub account needed.

**[Get your own site](https://afterwrd.app/)** ·
[How it's different from Facebook](https://afterwrd.app/compared/) ·
[How it works](https://afterwrd.app/how-it-works/) ·
[Help](https://afterwrd.app/help/)

## What it looks like

Home, with your posts and friends' together (friends' posts come from their own sites):

<img src="docs/screenshots/home-desktop.png" alt="Home: a post with a photo of a birthday cake and friends' comments, beside a list of friends" width="760">

A friend's page, read from their site; a group with its events; and on a phone, Home and a group's calendar:

<img src="docs/screenshots/friend-desktop.png" alt="A friend's page: their post with three photos and a comment" width="370"> <img src="docs/screenshots/group-desktop.png" alt="A book club group: two events with Going, Maybe and Can't go, and a post with a comment" width="370">

<img src="docs/screenshots/home-phone.png" alt="Home on a phone" width="240"> <img src="docs/screenshots/calendar-phone.png" alt="A group's calendar on a phone" width="240">

<sub>The people and photos are made up (`npm run test:e2e -- screenshots` makes these pictures from local sites).</sub>

## Get your own site

### On Cloudflare

This is the easy way: a few minutes, on a phone or a computer.

1. **Open <https://afterwrd.app/>** and press *Get my own site*. If you haven't a Cloudflare account, it helps you make one.
   If you already use Cloudflare for other things, make a separate account just for afterwrd.
2. **Give your name and press *Allow*** on Cloudflare's page. The installer then has an hour's access to put afterwrd in
   your account, at `afterwrd.<your-name>.workers.dev`.
3. **Set up your site.** Make a passkey (your face, fingerprint or device PIN) and keep the recovery code it shows you
   somewhere safe.
4. **Press *Allow* twice more**, so your site can keep itself up to date and friends' sites can check it's genuine.

Then write a post and invite a friend. Cloudflare's free plan includes 5 GB for your posts, photos and videos.

### On your own server

With Docker and an address for your site, a [Docker image](worker/selfhost/README.md) runs the same afterwrd on workerd,
the open-source engine behind Cloudflare's Workers. It can be friends and share groups with sites on Cloudflare. Friends'
sites can't check a self-hosted site, so keeping it safe is up to you.

## What you can do

- **Posts.** Write with up to 20 photos, a poll, or an @mention, for all your friends or just some. You can change the words
  for 15 minutes, until someone replies. There's a private diary too.
- **Photos.** Albums of your own, and shared ones in groups. Hidden details, such as where a photo was taken, are removed
  before it's uploaded.
- **Friends.** Invite someone with a link, a QR code or a code to type. It works once, for a week. Friends can also introduce
  two people who'd get on. There's no "people you may know", as that would give away who your friends' friends are.
- **Groups.** Each is a small site of its own, for up to 1,000 members, with posts, photos, albums and a calendar. Its
  admins decide who's in. A free Cloudflare account holds about nine.
- **Events.** Invite the friends you choose, see who's going, and add it to your phone's calendar.
- **Notifications.** Your phone buzzes only if you turn it on, and only for events, mentions, and someone reporting that
  something on your post, or in a group you help run, might be illegal. There are no emails.
- **Safety.** Mute or block someone, turn comments off, or tell a group's admins about a post.
- **Everything in one download.** Posts, photos, and comments still on the posts they belong to, as
  [ActivityStreams](https://www.w3.org/TR/activitystreams-core/) JSON. Or move to another afterwrd site and keep your
  identity, friends and posts.

There are no private messages: WhatsApp, Signal and the like do that better. [Help](https://afterwrd.app/help/) has steps for
everything.

## Bringing your Facebook years

Ask Facebook to *Download your information* (all of it, as **JSON**, media quality *High*), then choose the zip on your
site's *Import* page. [Help](https://afterwrd.app/help/#facebook) has the steps.

- **It's read in your browser.** Only what you tick is uploaded: posts and photos, unless you choose more. afterwrd never
  signs in to Facebook or fetches anything from it.
- **Friends see only what you say they can**: your Facebook posts, your photos, both or neither. Comments, likes and your
  friends list are never shown to them.
- **Import again any time.** A newer download replaces the old one. What you've written on afterwrd stays.

Some things are missing from Facebook's own download. It doesn't say which post a comment was on. It names people without
saying which of two with the same name it means, so they're merged. Photos you're tagged in are only links. Files over 95 MB,
the most Cloudflare takes in one upload, are left out with a note.

## Keeping it safe

- **Your Cloudflare account is the key to your site.** Look after however you sign in to it: your Apple or Google account,
  or a strong password you use nowhere else.
- **Keep your recovery code away from your devices.** If you lose them all, *Lost your device?* on the sign-in page gets you
  back in through Cloudflare, and the code lets you post again.
- **Only open device links on your own devices, and send an invite only to the person it's for.** Whoever opens one first
  gets to use it.
- **Look at new-device warnings.** If one wasn't you, remove it in *Your devices*. Removing a device that signs for you, or
  using the recovery code, takes 7 days and can be cancelled, so a thief can't quietly lock you out.
- **Updates install themselves** three days after release (one, for a security fix), or straight away with *Install it
  now*. Only releases signed with afterwrd's own key are ever installed.
- **Friends' sites check yours** a few times a week: that it's running exactly a signed release, and nothing else. They can
  read its code but never change it. Anything wrong shows on both your *Update* pages.

[SECURITY.md](SECURITY.md) says exactly what each permission covers, and how to
[check a release yourself](SECURITY.md#check-it-yourself).

## How it works

- **Your site is a Cloudflare Worker**, with its database and photos in SQLite Durable Objects beside it. It uses nothing
  that needs a card. (A site installed before 3.0.0 may still have an unused D1 database, which you can delete. Each group
  has an empty one too: keep those.)
- **Sites talk directly**, in signed calls. There's no directory and no central server. afterwrd.app serves only the
  installer and its web pages.
- **Everything you write is signed in your browser**, and the site that keeps a conversation signs the order it came in.
  So no site, yours included, can change, invent or quietly drop what someone said.
- **It isn't end-to-end encrypted.** Your site, and Cloudflare, can read what it stores.
  [Here's why](https://afterwrd.app/how-it-works/#secure).

[PROTOCOL.md](PROTOCOL.md) describes every call between sites. [docs/architecture.md](docs/architecture.md) explains how the
code is put together.

## How afterwrd is made

afterwrd is written using an AI coding assistant (Anthropic's Claude), which has written all of its code. The direction, and
the decisions that shape it, are carefully considered human ones: what it's for, what it leaves out, and keeping it
private, calm and free to run.

Because of that, it's built to be checked rather than trusted:

- **All the code is public**, and every release is built from a tagged commit. You can rebuild it and get the same files.
- **More than 2,000 automated checks** run before every release, on real copies of afterwrd talking to each other,
  including forged and hostile requests.
- **AI agents that didn't write the code review its security** at each major step. There hasn't yet been a review by a
  human security expert, and one would be very welcome.

Found a problem? Please [open an issue](https://github.com/afterwrd/afterwrd/issues). For anything security-related,
[report it privately](https://github.com/afterwrd/afterwrd/security/advisories/new) instead, so it can be fixed before
it's public.

## Working on afterwrd

What someone taking it on needs, in the order they'll need it. The code is in `worker/`; everything below is run there.

- **Get it running.** `git clone https://github.com/afterwrd/afterwrd && cd afterwrd/worker && npm install`. Then
  `npm run dev` (the site brings its database up to date on its first request), `npm run owner -- "Test" --local`,
  open the device link it prints and make a passkey. Passkeys work on `localhost` but not on `127.0.0.1`. Import a
  Facebook download at `http://localhost:8787/_admin/import`.
- **Read the rules first.** [docs/architecture.md](docs/architecture.md): where every file lives and why, and the
  rules for pages, actions, the database, limits and comments. [PROTOCOL.md](PROTOCOL.md): how sites talk to each
  other, call by call. [SECURITY.md](SECURITY.md): what afterwrd defends against, and how to report a problem.
- **Check.** `npm run check`: the type checks and the code's own rules (every file listed in architecture.md, every
  unescaped bit of a page accounted for). GitHub runs it on every push to `main` and every pull request. `npm run test:quick`: the tests that need
  no browser, in about ten seconds.
- **Test.** `npm run test:e2e`: real copies of afterwrd on one computer, talking to each other as friends' sites and
  groups do, with stand-ins for Cloudflare and GitHub; `npm run test:e2e -- <suite>` for some of them, and
  `npm run test:e2e -- upgrade` to update sites made by an earlier release. All of it before every release:
  [worker/test/e2e/README.md](worker/test/e2e/README.md) lists every suite.
- **Self-hosting.** [worker/selfhost/README.md](worker/selfhost/README.md): the same code on your own server, in Docker.
- **Releasing.** Bump `version` in `worker/package.json`, commit, then tag and push:
  `git tag -a v<version> -m "afterwrd <version>" && git push origin v<version>`. A GitHub Action
  (`.github/workflows/release.yml`) builds the release from the tagged code and publishes it with every file attached,
  and another (`image.yml`) builds and publishes the self-hosted image. To build a release locally instead:
  `npm run release -- --base https://github.com/afterwrd/afterwrd/releases/download/v<version>`.
- **Signing.** Then the release is signed with afterwrd's release key: from a clean checkout at the tag (a separate
  `git worktree` is easiest), `npm ci --ignore-scripts && node scripts/sign.mjs <version>` adds it to
  `signatures/index.json`, which is committed to `main`. Until it's signed, no site installs or offers it, and the
  installer doesn't use it.
- **Licences.** After adding, removing or upgrading a dependency, run `npm run notices` and commit the updated
  `public/static/licenses.txt`, which carries the licences of everything installed with afterwrd. The release won't
  build while it's out of date, or if the Worker bundles a package it doesn't cover.

The scripts in `worker/scripts/` (each says more at its top):

- `release.mjs`: packages a release (`npm run release`): its code, site files and manifest.
- `sign.mjs`: signs a published release, after rebuilding it and checking it's byte for byte what GitHub published.
- `release-key.mjs`: makes the release-signing key, once.
- `etag-worker/`: a Worker that never answers, which `sign.mjs` uploads each release to, to read back the fingerprint
  Cloudflare gives its code for friends' checks.
- `check-site.mjs`: compares the code a site is running, read from Cloudflare, with a release.
- `owner.mjs`: the owner of a site on this computer, from the terminal (`npm run owner`).
- `local-site.mjs`: finds a local site's database file, for `owner.mjs` and the tests.
- `notices.mjs`: writes `public/static/licenses.txt` (`npm run notices`).
- `asset-hashes.mjs`: records the hash of every site file, so the code checks each one before sending it (run by
  every build).
- `schema.mjs`: the database a new site makes, in memory, for the tools and tests.
- `row-types.mjs`, `unescaped.mjs`, `where.mjs`: parts of `npm run check` (table row types; every unescaped bit of a
  page listed; architecture.md naming every file).

## Licence

afterwrd is free software, licensed under the [GNU Affero General Public License v3.0 or later](LICENSE).
Anyone can use it, change it and share it, free. If you change it and let other people use your version over a
network, you must offer them its source code under the same licence, so it can't be taken private.

**No warranty.** afterwrd is provided as is, without any warranty (sections 15 and 16 of the licence say so in full).
You run your own site, in your own Cloudflare account or on your own server, and are responsible for it, including
keeping it up to date. Think carefully about what you import, and look after how you sign in to your Cloudflare
account.

afterwrd includes other open-source projects under their own licences (MIT, BSD, Apache 2.0 and the SIL Open Font
Licence), listed with their full texts in [worker/public/static/licenses.txt](worker/public/static/licenses.txt),
which every afterwrd site also serves at `/static/licenses.txt`.

afterwrd isn't affiliated with or endorsed by Meta or Cloudflare. Facebook and Meta are trademarks of Meta Platforms, Inc.
