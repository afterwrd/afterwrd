// What a release's version looks like, and which of two is newer. The one place: the update code (update.js, auto.js,
// migrate.js), the signed list (releases.js) and afterwrd.app (central/) all decide "is this release newer?", and a
// wrong copy in one of them would offer or refuse the wrong release. Imports nothing, so a script
// (scripts/release.mjs) can use it too.

/** A version, as the signed list and the manifests write it: major.minor.patch. */
export const VERSION_RE = /^\d+\.\d+\.\d+$/;

/** A release's tag on GitHub: v2.12.0. */
export const TAG_RE = /^v\d+\.\d+\.\d+$/;

/**
 * Whether version `a` is newer than version `b` (both x.y.z, already checked against VERSION_RE).
 * @param {string} a @param {string} b
 */
export function isLaterVersion(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
