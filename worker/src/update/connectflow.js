// Connecting to Cloudflare, one flow for every way of doing it: a page on this site saying what's about to be asked for,
// Cloudflare's own Allow page, and back here through afterwrd.app's relay with a one-time code, which only the browser
// that started can use. The guards are written here and nowhere else, so a new way of connecting can't be made without
// them:
//   - it starts only from this site's own pages, never from a link on another site (cloudflare.js fromHere);
//   - it finishes only in the browser that started it (the state and PKCE secret, in a short cookie), once.
// Its users, each with its own cookie, scope and words: an hour's token (hourtoken.js), automatic updates
// (autoconnect.js), friends' checks (checkgrant.js) and getting back in (owner/recover.js). The installer has a flow of
// its own (central/index.js): it's registered with Cloudflare as a return address, so there's no relay and no page.
//
//   GET  <at>start         the cookie, and the page before Cloudflare's (or straight there)
//   GET  <at>done#code=…   back through the relay: a page that posts the code to…
//   POST <at>finish        {code, state}: checked against the cookie (back), then swapped for the token (exchange)
import { allowPage, donePage } from "../views/cloudflare.js";
import { allowLink, exchangeCode, fromHere, OAUTH_VALUE_RE } from "./cloudflare.js";
import { macOf, macOk } from "../owner/challenge.js";
import { htmlResponse, json, readCookie, withCookie } from "../base/util.js";

const START_SECONDS = 600;

/** Where a new site's setup ends, after its permissions, allowed or not (views/pages.js setupDonePage). */
export const SETUP_DONE = "/_admin/setup/done";

/**
 * A way of connecting. `at`: what its three paths start with. `cookie`: `<state>.<verifier>[.<note>…]`, the notes being
 * whatever the flow needs back (words with no "."). `seal`: the cookie is signed by this site under that name, for a flow
 * a signed-out stranger can start, so what finishes it was started here (security review 2026-11 L15). `elsewhere`:
 * the answer to a start from another site. `words`: why it can't finish: too late or never started, or not this one.
 * @param {{ at: string, cookie: string, cookiePath?: string, scopes: string, seal?: string | null,
 *   elsewhere: () => Response, words: { expired: string, notThis: string } }} flow
 */
export function connectFlow({ at, cookie, cookiePath = "/", scopes, seal = null, elsewhere, words }) {
  // Lax, so the cookie comes along when the relay page sends the browser back here.
  const keep = (value, seconds) => `${cookie}=${value}; Path=${cookiePath}; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
  /** @param {Response} response */
  const cleared = (response) => withCookie(response, keep("", 0));
  const refuse = (error, status = 400) => cleared(json({ error }, status));
  const parts = (request) => (readCookie(request, cookie) ?? "").split(".");

  return {
    /**
     * GET <at>start: `kind`, the page before Cloudflare's (views/cloudflare.js allowPage), and where its "Not now" goes
     * (`skip`), or, `straight`, on to Cloudflare, when the page before the last Allow has already said what this is.
     * @param {Request} request @param {any} env @param {URL} url
     * @param {{ kind: Parameters<typeof allowPage>[0], notes?: string[], skip?: string | null, straight?: boolean }} options
     */
    async start(request, env, url, { kind, notes = [], skip = null, straight = false }) {
      if (!fromHere(request)) return elsewhere();
      const { verifier, state, link } = await allowLink(`${url.origin}${at}done`, scopes);
      const value = [state, verifier, ...notes].join(".");
      const started = keep(seal ? `${value}.${await macOf(env, `${seal}.${value}`)}` : value, START_SECONDS);
      return withCookie(straight ? Response.redirect(link.toString(), 302) : htmlResponse(allowPage(kind, link, url.host, { skip })), started);
    },

    /** The notes this browser's cookie has, for the page it comes back to (nothing is checked yet). @param {Request} request */
    notes: (request) => parts(request).slice(2),

    /** GET <at>done: the page that posts the code on. @param {{ carryOn?: string | null }} [options] */
    done: (options) => htmlResponse(donePage(`${at}finish`, options)),

    /**
     * POST <at>finish: whether this is the connection this browser started. `refused` is the answer if not. If it is, its
     * `notes`, and `exchange`, which swaps the code for the token (cloudflare.js exchangeCode: throws, in words to show).
     * @param {Request} request @param {any} env @param {URL} url @param {any} body
     * @returns {Promise<{ refused: Response, notes?: undefined, exchange?: undefined }
     *   | { refused?: undefined, notes: string[], exchange: () => Promise<any> }>}
     */
    async back(request, env, url, body) {
      const value = parts(request);
      const mac = seal ? value.pop() : null;
      const [state, verifier, ...notes] = value;
      if (!state || !verifier) return { refused: refuse(words.expired) };
      if (seal && !(mac && await macOk(env, `${seal}.${value.join(".")}`, mac))) return { refused: refuse(words.expired) };
      if (typeof body.state !== "string" || body.state !== state) return { refused: refuse(words.notThis) };
      if (typeof body.code !== "string" || !OAUTH_VALUE_RE.test(body.code)) return { refused: refuse("Cloudflare didn't send a code.") };
      return { notes, exchange: () => exchangeCode(env, body.code, verifier, url.origin) };
    },

    /** An answer that ends the connection, whatever came of it: its cookie goes. */
    cleared,
    /** The same, with why it didn't work. */
    refuse,
  };
}
