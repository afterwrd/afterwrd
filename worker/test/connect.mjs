// Connecting to Cloudflare (src/update/connectflow.js) and what a lasting permission may be (lastinggrant.js), without a
// browser: every way of connecting is one of these flows, so what each refuses is tried here once, on one a signed-in
// owner starts and on one anybody can (its cookie signed). Run by quick.sh, which bundles the code first.
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
const { connectFlow, lastingGrant, local } = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);

let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`); };

const raw = new DatabaseSync(":memory:");
raw.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
const env = { DB: local({
  sql: { exec(text, ...params) {
    const rows = raw.prepare(text).all(...params);
    return { toArray: () => rows, one: () => rows[0], rowsRead: rows.length, rowsWritten: 0, columnNames: Object.keys(rows[0] ?? {}) };
  } },
  transactionSync: (work) => work(),
}) };

const HERE = "https://afterwrd.ann.workers.dev";
const words = { expired: "expired", notThis: "not this one" };
const make = (options) => connectFlow({ at: "/_x/", cookie: "x", scopes: "a.read", elsewhere: () => new Response("elsewhere", { status: 403 }), words, ...options });
const asked = (from, cookie) => new Request(`${HERE}/_x/start`, { headers: { ...(from && { "Sec-Fetch-Site": from }), ...(cookie && { Cookie: cookie }) } });
const url = new URL(HERE);
const CODE = "a-one-time-code";

// Cloudflare's token endpoint, stood in for: what it was sent.
const sent = [];
globalThis.fetch = async (to, init) => { sent.push([String(to), Object.fromEntries(init.body)]); return Response.json({ access_token: "access-token-1" }); };

for (const [name, flow] of [["a flow the owner starts", make()], ["one anybody can start (its cookie signed)", make({ seal: "x" })]]) {
  for (const from of ["cross-site", "same-site", "nonsense"]) {
    const answer = await flow.start(asked(from), env, url, { kind: "connect" });
    check(`${name}: not started from elsewhere (${from}), and no cookie given`, answer.status === 403 && !answer.headers.get("Set-Cookie"));
    const straight = await flow.start(asked(from), env, url, { kind: "checks", straight: true });
    check(`…nor straight on to Cloudflare (${from})`, straight.status === 403 && !straight.headers.get("Location"));
  }
  const started = await flow.start(asked("same-origin"), env, url, { kind: "connect", notes: ["one", "two"] });
  const set = started.headers.get("Set-Cookie") ?? "";
  const cookie = set.split(";")[0];
  check(`${name}: started from the site's own page`, started.status === 200 && /; HttpOnly; Secure; SameSite=Lax$/.test(set));
  const [state, verifier] = cookie.slice(2).split(".");
  const link = /href="(https:\/\/dash[^"]+)"/.exec(await started.text())?.[1].replaceAll("&amp;", "&") ?? "";
  check("…the page's link carries the state, the scope and a challenge, never the secret", new URL(link).searchParams.get("state") === state
    && new URL(link).searchParams.get("scope") === "a.read" && !link.includes(verifier));
  const back = (sentBack, withCookie = cookie) => flow.back(asked(null, withCookie), env, url, sentBack);
  const refusal = async (answer) => answer.refused && !answer.exchange && answer.refused.status === 400
    && /Max-Age=0/.test(answer.refused.headers.get("Set-Cookie") ?? "") ? (await answer.refused.json()).error : null;
  check("…not finished by a browser that didn't start it", await refusal(await back({ state, code: CODE }, "")) === "expired");
  check("…nor with another state, or none, or one that isn't text", await refusal(await back({ state: `${state}x`, code: CODE })) === "not this one"
    && await refusal(await back({ code: CODE })) === "not this one" && await refusal(await back({ state: [state], code: CODE })) === "not this one");
  check("…nor without a proper code", /code/.test(await refusal(await back({ state })) ?? "") && /code/.test(await refusal(await back({ state, code: "<x>" })) ?? ""));
  if (cookie.split(".").length === 5) { // signed
    const [s, v, one, two, mac] = cookie.slice(2).split(".");
    for (const [what, value] of [["another secret", [s, `${v}x`, one, two, mac]], ["another note", [s, v, "three", two, mac]],
      ["a note taken out", [s, v, one, mac]], ["no signature", [s, v, one, two]], ["a made-up one", [s, v, one, two, "AAAA"]]]) {
      check(`…nor from a cookie this site didn't sign (${what})`, await refusal(await back({ state, code: CODE }, `x=${value.join(".")}`)) === "expired");
    }
  }
  check("…and nothing was asked of Cloudflare for any of those", sent.length === 0);
  const came = await back({ state, code: CODE });
  check("…finished by the one that did, with its notes back", !came.refused && came.notes.join() === "one,two");
  const data = await came.exchange();
  check("…the code swapped with the secret from the cookie", data.access_token === "access-token-1" && sent.length === 1
    && sent[0][1].code === CODE && sent[0][1].code_verifier === verifier);
  sent.length = 0;
}
check("the one anybody can start does have a signed cookie", (await make({ seal: "x" }).start(asked("same-origin"), env, url, { kind: "recover" }))
  .headers.get("Set-Cookie").split(";")[0].split(".").length === 3);

// A lasting permission: never kept if it's wider than was asked for.
const grant = lastingGrant({ name: "x", scopes: "offline_access a.read", words: { none: "none", wider: "wider" } });
const why = (data) => { try { grant.check(data); return null; } catch (error) { return error.message; } };
const refresh_token = "a-refresh-token";
check("what was asked for is taken, or less", why({ refresh_token, scope: "a.read offline_access" }) === null && why({ refresh_token, scope: "a.read" }) === null);
check("anything wider isn't", why({ refresh_token, scope: "offline_access a.read a.edit" }) === "wider" && why({ refresh_token, scope: "a.edit" }) === "wider");
check("nor an answer that doesn't say", why({ refresh_token }) === "wider" && why({ refresh_token, scope: ["a.read"] }) === "wider");
check("nor one without background access", why({ scope: "a.read" }) === "none" && why({ refresh_token: "<x>", scope: "a.read" }) === "none");

console.log(failed ? `\n${failed} failed.` : "\nAll passed.");
process.exit(failed ? 1 : 0);
