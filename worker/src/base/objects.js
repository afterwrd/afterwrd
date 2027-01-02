// How a site reaches its own Durable Objects, and the one check they make of whoever calls them. The site's objects are
// "site" (its database), "outbox" (notes waiting to go to friends), "vault" (the few secrets kept for automatic updates
// and friends' checks) -- all of the Outbox class -- and the 16 media shards (MediaStore). Every call to them but `fetch`
// carries the site's own key (env.OUTBOX_KEY, a secret only this site's Worker has). Another Worker in the same account
// can be bound to these objects by naming this site's Worker, but can't know the key, so gets nothing from them.
// This file imports nothing, so feature files can reach the objects without importing the classes' files.

/**
 * Whether `key` is the site's own key. The one place that decides. A Worker without a key takes no call at all: every
 * site and group has one (afterwrd makes one at install, and an update gives one to a Worker without).
 * Compares every byte, whatever differs, so how long it takes says nothing.
 * @param {any} env @param {unknown} key
 * @returns {boolean}
 */
export function checkKey(env, key) {
  const own = env.OUTBOX_KEY;
  if (typeof own !== "string" || !own) return false;
  const a = new TextEncoder().encode(typeof key === "string" ? key : "");
  const b = new TextEncoder().encode(own);
  let differ = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) differ |= (a[i] ?? 0) ^ b[i];
  return !differ;
}

/**
 * The site's object called `name` ("site", "outbox", "vault"), whose every call but `fetch` carries the site's key.
 * @param {any} env @param {string} name
 * @returns {any}
 */
export function objectNamed(env, name) {
  const stub = env.OUTBOX.get(env.OUTBOX.idFromName(name));
  const key = typeof env.OUTBOX_KEY === "string" ? env.OUTBOX_KEY : "";
  return new Proxy(stub, {
    get(target, prop) {
      const value = target[prop];
      if (typeof prop !== "string" || prop === "fetch" || prop === "then" || typeof value !== "function") return typeof value === "function" ? value.bind(target) : value;
      return (...args) => target[prop](key, ...args);
    },
  });
}

/** The object holding the site's database: an Outbox object named "site" (no new kind of object: scripts/release.mjs). */
export const siteObject = (env) => objectNamed(env, "site");

/** The object holding notes waiting to go to friends' sites. */
export const outbox = (env) => objectNamed(env, "outbox");

// The secrets live in an object of their own, named "vault": separate storage from the queue of notes (the object called
// "outbox"), whose alarm and sending code never see it. Not a class of its own, as a new class can't be installed
// carefully (scripts/release.mjs refuses one without --new-store).
export const vault = (env) => objectNamed(env, "vault");

/**
 * The media shard that holds the file whose hash is `hash` (by its first character). Its calls carry the site's key as
 * the others do, so no other Worker in the account can read or delete anyone's photos (security review 2026-11 L13).
 * @param {any} env @param {string} hash
 */
export function mediaStore(env, hash) {
  const stub = env.MEDIA.get(env.MEDIA.idFromName(`shard-${hash[0]}`));
  const key = typeof env.OUTBOX_KEY === "string" ? env.OUTBOX_KEY : "";
  return {
    has: (hashes) => stub.has(key, hashes),
    keepOnly: (hashes) => stub.keepOnly(key, hashes),
    mark: () => stub.mark(key),
    remove: (hashes, mark) => stub.remove(key, hashes, mark),
    fetch: (request) => {
      const keyed = new Request(request);
      keyed.headers.set("Afterwrd-Key", key);
      return stub.fetch(keyed);
    },
  };
}
