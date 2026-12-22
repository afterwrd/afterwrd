// Signed profiles (a person's name, signed by one of their browser keys): checking one that came from elsewhere, and
// keeping the newest. The owner's own is made in owner/keyroutes.js.
import { checkDelegation } from "./identitychain.js";
import { checkAs, decode, fromB64url } from "../../public/static/signed.js";
import { now } from "../base/util.js";
import { keptStamp } from "./recordcheck.js";

// A signed profile dated further ahead than this isn't taken: its time is the signer's word, and one dated years ahead
// would stay the newest for good, so nothing the person signs later would ever replace it (security review 2026-11 L6).
const PROFILE_AHEAD = 600;

/**
 * Whether a signed profile ({bytes, key, signature, delegation: {bytes, proof}, stamp}) is `state`'s person's, as signed
 * by one of their browser keys while it was allowed to, and kept by their site (`stamp`).
 * Returns the profile ({name, at}) or null.
 */
export async function checkProfile(envelope, state, clock = now()) {
  const bytes = typeof envelope?.bytes === "string" ? fromB64url(envelope.bytes) : null;
  const profile = bytes && decode(bytes);
  if (!profile || profile.v !== 2 || profile.kind !== "profile" || profile.person !== state.id || typeof profile.name !== "string"
    || !Number.isSafeInteger(profile.at) || profile.at > clock + PROFILE_AHEAD) return null;
  // Its owner's site's stamp, when it kept it (security review 2026-12 A3): the delegation is checked then, not at the
  // time its signer wrote in it, so a browser signed out (or a removed passkey's) can't date one to before.
  const stamped = await keptStamp(envelope.stamp, "profile", bytes, state);
  if (stamped === false || profile.at > stamped + PROFILE_AHEAD) return null;
  const delegation = typeof envelope.delegation?.bytes === "string" ? fromB64url(envelope.delegation.bytes) : null;
  const key = delegation && (await checkDelegation(delegation, envelope.delegation.proof, state, stamped));
  if (!key || key !== envelope.key || !(await checkAs("profile", key, bytes, envelope.signature))) return null;
  return { name: profile.name.slice(0, 100), at: profile.at };
}

/**
 * Keeps `profile` (checked: checkProfile gave `at`) as `person`'s signed name, unless the one kept is as new or newer:
 * anyone passing on an old signed profile can't put back an old name. Whether it was kept.
 */
export async function keepNewerProfile(db, person, profile, at) {
  const row = await db.prepare("SELECT profile FROM identities WHERE person = ?").bind(person).first();
  if (!row) return false;
  let kept = null;
  try { kept = row.profile ? decode(fromB64url(JSON.parse(String(row.profile)).bytes))?.at : null; } catch {}
  if (Number.isSafeInteger(kept) && kept >= at) return false;
  // Only if no one kept another meanwhile.
  const { meta } = await db.prepare("UPDATE identities SET profile = ? WHERE person = ? AND profile IS ?")
    .bind(JSON.stringify(profile), person, row.profile ?? null).run();
  return Number(meta?.changes ?? 0) > 0;
}
