// Shapes that several files share, for the type checks (`npm run check`; the code itself is plain JavaScript).

/** Automatic updates, as the Update page and Home show them (src/update/auto.js autoState). */
interface AutoState {
  on: boolean;
  later?: boolean;
  /** Why they can't run (Cloudflare no longer allows it, say). */
  problem?: string | null;
  since?: number;
  signed?: boolean;
  running?: boolean | object | null;
  /** The release it'll install next, and when (after: seconds), or that it's waiting to be signed, or failed here. */
  next?: { version?: string; after?: number; unsigned?: boolean; failed?: boolean; [more: string]: unknown } | null;
  /** The last one: its version and how it went ("done", "kept", "unhealthy"…). */
  last?: { version?: string; result?: string; at?: number; [more: string]: unknown } | null;
  /** A release that's waiting to install. */
  waiting?: { version?: string; needsHand?: boolean; [more: string]: unknown } | null;
  lastCheck?: unknown;
  refusedAt?: number | null;
  groups?: unknown;
  /** "Get updates first": signed releases install without waiting the days out. */
  early?: boolean;
}

/** Whether friends' sites may check this one by themselves (src/update/friendchecks.js). */
interface CheckGrant {
  on?: boolean;
  later?: boolean;
  problem?: string | null;
}

/**
 * What a check of a site found (src/update/checks.js checkSite, and a friend's automatic check, friendchecks.js
 * checkFriend, adds its own fields). Kept as JSON in friend_checks.result, so a field renamed here is renamed in rows
 * already kept: add, don't rename. What it means is read in src/update/friendchecks.js (codes, verdict) and src/views/checks.js (words).
 */
interface CheckResult {
  site: string;
  /** The Worker's name: the first part of the site's address. */
  script: string;
  checkedAt: number;
  /** No single Worker to check (none, or one in several accounts allowed), or its code couldn't be read: nothing else was looked at. */
  problem?: "missing" | "several" | "unreadable";
  /** The last six characters of the account's id, to show. */
  account?: string;
  /** The whole id, for the automatic check's next step; never kept. */
  accountId?: string;
  /** The account allowed isn't (or couldn't be shown to be) the one at the site's address. */
  tieFailed?: boolean;
  created?: number | null;
  modified?: number | null;
  /** The release its code says it is, or null if that couldn't be read. */
  version?: string | null;
  /** Its code against that release: file by file, or why it couldn't be compared. */
  code?: "matches" | "different" | "unknown" | "no-release" | "release-unavailable";
  /** The release it says it is isn't in the signed list. */
  unsigned?: boolean;
  /**
   * With code "different": the files that differ. On a friend's automatic check whose code matches: what the look at
   * its site files found, in words (also in problems).
   */
  files?: CheckFile[] | string[];
  /** A newer release than it runs (not one that fixed a security problem: that's in problems). */
  newer?: string;
  liveVersion?: string;
  /** What's serving isn't the release as signed, or couldn't be confirmed to be. */
  servingMismatch?: boolean;
  servingUnconfirmed?: boolean;
  /** Other Workers in the account Cloudflare wouldn't hand over, so they couldn't be looked at. */
  unread?: string[];
  /** Everything else that needs a look, in words. Absent when `problem` is set. */
  problems?: string[];
  // A friend's automatic check adds:
  /** Every version uploaded or made live since its last check (friendchecks.js uploadsSince). */
  versions?: CheckVersions;
  /** `unread` twice running: a finding. */
  unreadAgain?: boolean;
  /** Releases whose fingerprint was worked out again and found to have changed. */
  fingerprintsChanged?: string[];
  automatic?: boolean;
  startedAt?: number;
  /** It looked at every upload in the right account, so the next check starts after it. */
  complete?: boolean;
}

/** A file of a site's code that isn't the release's. */
interface CheckFile { name: string; why: "different" | "extra" | "missing" }

/** The uploads a friend's automatic check looked at (friendchecks.js uploadsSince). */
interface CheckVersions {
  checked?: number;
  /** Those that weren't a signed release (or, `files`, sent files without its code; `wired`, storage elsewhere). */
  unknown?: { number: number | null; at: number; live: boolean; files?: boolean; wired?: boolean }[];
  /** More than one check looks at. */
  more?: boolean;
  /** Since when (seconds). */
  from?: number;
  /** How far one that couldn't look at them all got. */
  upTo?: number;
  /** The signed list has no fingerprints yet, so nothing could be looked at. */
  none?: boolean;
}

/** A friend's check that couldn't be made (friend_checks.result with verdict "couldn't check"). */
interface CheckRefusal {
  site: string;
  why: string;
  startedAt: number;
  /** Their site doesn't let friends check it. */
  off?: boolean;
  /** Their site's checks for today were used up. */
  busy?: boolean;
  /** It was this site that couldn't finish it, so it isn't counted as refused. */
  ours?: boolean;
}

/** This site's newest check of a friend's site (friendchecks.js friendCheckResults). */
interface FriendCheck {
  id: number;
  connection_id: number;
  name: string;
  checked_at: number;
  verdict: "all good" | "needs a look" | "couldn't check" | "not finished";
  result: CheckResult & Partial<CheckRefusal>;
  seen_at: number | null;
  /** Checks in a row their site wouldn't allow. */
  refusals: number;
}

/** A link in the header's menus (src/views/nav.js): badge is a count, or true for a dot. */
interface MenuItem {
  key: string;
  label: string;
  href: string;
  badge?: number | boolean | null;
}

/** A release's details from its manifest, as far as the checks need them. */
interface ReleaseInfo {
  version?: string;
  securityFix?: string;
  [more: string]: unknown;
}

// The site's database: no Cloudflare binding (since 3.0.0 a site has no D1), but the D1-shaped client to its own
// object that the Worker and every object put in env.DB (src/base/sqlite.js local and remote).
interface Env {
  DB: D1Database;
}

// Where a copy came from: a friend's site or a group's (src/copies/sources.js makes them). Data only: `kind` says
// which, so a check narrows `row` to its table's row type. `key` is the allowance's (c<id>, g<id>); `tag`, what
// notifications are tagged with (<id>, g<id>), so a newer one about the same thing replaces the last.
interface FriendSource {
  kind: "friend"; id: number; column: "connection_id"; key: string; tag: string; host: string | null; origin: string; name: string;
  page: string; timeout: undefined; row: Row<"connections">; person: string | null;
}
interface GroupSource {
  kind: "group"; id: number; column: "group_id"; key: string; tag: string; host: string; origin: string; name: string;
  page: string; timeout: number; row: Row<"groups">;
}
type Source = FriendSource | GroupSource;

// What a note from another site is received with (copies/notes.js receiveNotes): this site, and its owner.
interface NoteContext { env: Env; url: URL; work: any; me: { person: string } }
