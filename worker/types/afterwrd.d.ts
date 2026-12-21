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
