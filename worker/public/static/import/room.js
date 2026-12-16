// Before an import or a move: whether Cloudflare's free plan has room for what it will write today (src/move/importer.js
// writesCheck, security review 2026-12 H4). Too much for a day at all: refused, with why. Enough that today's might
// run out, which stops the site and its groups saving anything until midnight UTC: asked first.
import { askFirst } from "../ui/confirm.js";

const n = (x) => Math.round(x).toLocaleString("en-GB");

/**
 * Throws if `size` (writesCheck's answer) is too big for a day; asks if it may use up today's; resolves whether to go on.
 * @param {{ ok?: boolean, writes?: number, files?: number, today?: number, limit?: number, tooBig?: boolean, mayStop?: boolean }} size
 * @param {string} doing what's being done, for the words ("Bringing this in", "This move")
 */
export async function roomFor(size, doing) {
  if (size.ok || (!size.tooBig && !size.mayStop)) return true;
  const limit = n(size.limit ?? 100_000);
  if (size.tooBig) {
    throw new Error(`This is too big for Cloudflare's free plan: it would make about ${n(size.writes ?? 0)} changes to your site's database at once, and the plan allows ${limit} a day for everything in your Cloudflare account. Leave some sections out and try again.`);
  }
  const midnight = new Date(Math.ceil(Date.now() / 86_400_000) * 86_400_000).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit" });
  return askFirst(`${doing} makes about ${n((size.writes ?? 0) + (size.files ?? 0))} changes to your site's database, and your Cloudflare account has made about ${n(size.today ?? 0)} today. The free plan allows ${limit} a day. If they run out, your site and your groups can't save anything until ${midnight} (midnight UTC), when they start again. If that happens while photos and videos are being sent, start again after then: those already sent aren't sent again.`, { ok: "Go ahead" });
}
