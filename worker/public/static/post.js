// Asking the owner's site to do something, from a script on one of its pages: what's sent, and what went wrong in words
// worth showing. Every signed-in page's script uses these. (The pages before signing in write their own, as those
// can only load the public files (src/base/static.js), and so does the installer, which isn't part of a site. The import
// sends through its own too: import/upload.js, which waits and tries again.)

/** Said when the site can't be reached at all (fetch itself fails: no signal, no Wi-Fi). */
export const OFFLINE = "You're not connected just now, so that hasn't been sent. Try again once you're back online.";

/**
 * The JSON the site answers a request with. Throws, with words to show, if it refused, went wrong or wasn't reached.
 * @param {Promise<Response>} asking @returns {Promise<any>}
 */
export async function answered(asking) {
  const response = await asking.catch(() => { throw new Error(OFFLINE); });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || `That didn't work (the site said ${response.status}). Try again.`);
  return data;
}

/** `body` posted to `path` as JSON: the site's answer (answered). @param {string} path @param {any} [body] */
export const postJson = (path, body = {}) => answered(fetch(path, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}));
