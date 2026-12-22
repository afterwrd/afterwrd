// Where to send someone next (`next` in an address, `back` in a form): only ever a path on this site, as the browser
// will read it. Every redirect the site makes from something it was sent goes through safeNext.

// Only a path on this site, resolved the way the browser will resolve it: "/\evil.example" and "/\t/evil.example"
// both look like paths but take browsers to another site. So does a path that resolves to "//…" ("/.//evil.example"):
// browsers read that as another site's address.
export function safeNext(next, url) {
  if (!next) return "/";
  let target;
  try {
    target = new URL(next, url.origin);
  } catch {
    return "/";
  }
  if (target.origin !== url.origin || target.pathname.startsWith("/_auth/") || /^\/[/\\]/.test(target.pathname)) return "/";
  return target.pathname + target.search + target.hash;
}

/** Where a form's `back` field says to go back to, as a path on this site: `safeNext` is the only thing that reads it. */
export function backPath(form, url, fallback = "/") {
  return safeNext(String(form.get("back") ?? fallback), url);
}

/** The same, as a URL on this site (to set a hash on, or to send the person on to). */
export function backTo(form, url, fallback = "/") {
  return new URL(backPath(form, url, fallback), url.origin);
}
