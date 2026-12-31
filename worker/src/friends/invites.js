// What an invite to be friends looks like (connect.js makes and answers them): a short code, which is this in a link,
//   https://afterwrd.ann-example.workers.dev/f/k7mq2xrp4t
// and this read out or typed, where there's nothing to tap,
//   ann-example k7mq2-xrp4t
// (the site's name and the code; the whole address when it isn't the usual afterwrd.<name>.workers.dev). There's no list
// of sites anywhere, so an invite always says whose it is.
//
// Between sites it goes as the token of a Connect link, /_connect/<token> (PROTOCOL.md 8.2): the code, made up to the
// length those have always been with hyphens. So a site from before there were codes takes one too, once it's in that
// form, which is how the page an invite opens hands it on. A token of any other shape is a link from before (3.2 and
// earlier), which only asks: its owner was told they'd approve whoever used it.
import { linkTarget, siteOrigin } from "../signed/sites.js";

// Nothing that reads as something else (i, l, o, 0, 1). 31^10 is about 50 bits: at a thousand tries a second for the
// whole week an invite lasts, the chance of finding one is under one in a million.
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
const LENGTH = 10;
const PADDING = "-".repeat(30);
const LONG_RE = /^\/_connect\/([\w-]{40,100})$/;
const SHORT_RE = /^\/f\/([a-z2-9-]{10,12})\/?$/i;
const CODE_TOKEN_RE = new RegExp(`^[${LETTERS}]{${LENGTH}}${PADDING}$`);
const USUAL_HOST_RE = /^afterwrd\.([a-z0-9-]+)\.workers\.dev$/;

/** A new code. Each letter is as likely as any other: a byte that would favour some is thrown away. */
export function newCode() {
  let code = "";
  while (code.length < LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(LENGTH * 2))) {
      if (byte < 256 - (256 % LETTERS.length) && code.length < LENGTH) code += LETTERS[byte % LETTERS.length];
    }
  }
  return code;
}

/** The token a code goes by between sites, however it was typed (capitals, hyphens), or null if it isn't one. @param {string} code */
export function tokenOf(code) {
  const token = code.toLowerCase().replaceAll("-", "") + PADDING;
  return CODE_TOKEN_RE.test(token) ? token : null;
}

/** Whether `token` is a code's, so an invite its owner has said yes with; not a link from 3.2 or before. @param {string} token */
export const isCode = (token) => CODE_TOKEN_RE.test(token);

/** The ways to give someone `code` from the site at `origin`: a link, and what to read out. @param {string} origin @param {string} code */
export function inviteWords(origin, code) {
  const { host } = new URL(origin);
  return { link: `${origin}/f/${code}`, code: `${USUAL_HOST_RE.exec(host)?.[1] ?? host} ${code.slice(0, 5)}-${code.slice(5)}` };
}

/** The site a name typed in front of a code means: "ann-example", or a whole address. */
function siteNamed(name, env) {
  if (!name.includes(".") && !name.includes(":")) return siteOrigin(`https://afterwrd.${name}.workers.dev`, env);
  return siteOrigin(`${name.startsWith("localhost:") ? "http" : "https"}://${name}`, env);
}

/**
 * An invite as someone pasted or typed it: a link (short, or from before), the whole message it came in, or a site's name
 * and a code. Where it goes, or what's wrong with it, as linkTarget says.
 * @param {string} text @param {URL} url this site's address @param {any} env
 * @returns {{ origin: string, token: string } | { problem: "unreadable" | "own" }}
 */
export function readInvite(text, url, env) {
  const long = linkTarget(text, url, env, LONG_RE);
  if (!("problem" in long) || long.problem === "own") return long;
  const short = linkTarget(text, url, env, SHORT_RE);
  if ("problem" in short) {
    if (short.problem === "own") return short;
    const typed = /(?:^|\s)([a-z0-9][a-z0-9.:-]*)\s+([a-z2-9]{5})[\s-]?([a-z2-9]{5})\s*$/i.exec(text);
    const token = typed && tokenOf(typed[2] + typed[3]);
    const origin = token && siteNamed(typed[1].toLowerCase(), env);
    if (!token || !origin) return { problem: "unreadable" };
    return origin === url.origin ? { problem: "own" } : { origin, token };
  }
  const token = tokenOf(short.token);
  return token ? { origin: short.origin, token } : { problem: "unreadable" };
}
