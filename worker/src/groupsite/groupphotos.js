// Photos in a group's posts, copied to the group's own site from the site of the member who posted them
// (groupposts.js), and the room they may take there.
import { mediaStore } from "../base/objects.js";

const COPYING_AT_ONCE = 4; // files copied side by side (Workers allow 6 connections open at once)
const COPY_TIMEOUT_MS = 20_000;
// Photos as members' sites make them (2560px JPEGs, upload.js) are well within these.
export const PHOTO_BYTES = 8_000_000;
export const THUMB_BYTES = 1_000_000;
export const GROUP_BYTES = 1_000_000_000; // all the group's photos: free Cloudflare accounts have 5 GB for everything

/** A body that stops with an error after `limit` bytes. */
function capped(body, limit) {
  let seen = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > limit) controller.error(new Error("too big"));
      else controller.enqueue(chunk);
    },
  }));
}

/**
 * Copies a member's photos here from their site, a few files at a time, each no bigger than it should be; the media
 * store checks each file matches its hash (and keeps one it already has). One call out per file: within the free
 * plan's 50 for a post's 20 photos and their thumbnails.
 */
export async function copyPhotos(env, photos) {
  // A photo no bigger than the size its writer signed (what the group's room for photos counts: security review
  // 2026-11 M7), and never bigger than PHOTO_BYTES.
  const files = [...new Map(photos.flatMap((p) => [[p.hash, [p.src, Math.min(PHOTO_BYTES, Number.isSafeInteger(p.size) && p.size > 0 ? p.size : PHOTO_BYTES)]],
    [p.thumb_hash, [p.thumbSrc, THUMB_BYTES]]])).entries()];
  const copyOne = async ([hash, [link, limit]]) => {
    let response;
    try {
      response = await fetch(link, { redirect: "manual", signal: AbortSignal.timeout(COPY_TIMEOUT_MS) });
    } catch {
      throw new Error("Couldn't fetch a photo from your site.");
    }
    if (!response.ok || !response.body || Number(response.headers.get("Content-Length")) > limit) {
      await response.body?.cancel();
      throw new Error("Couldn't fetch a photo from your site.");
    }
    const stored = await mediaStore(env, hash).fetch(new Request(`https://media/${hash}`, {
      method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: capped(response.body, limit),
    })).catch(() => null);
    if (!stored?.ok) throw new Error("A photo arrived damaged, or is too big.");
  };
  // A few at a time: 20 photos and their thumbnails one after another could take longer than the member's site waits.
  for (let i = 0; i < files.length; i += COPYING_AT_ONCE) await Promise.all(files.slice(i, i + COPYING_AT_ONCE).map(copyOne));
}
