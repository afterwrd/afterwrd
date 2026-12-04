// The self-hosted server itself (selfhost/): the release built as build.mjs builds it, run by serve.mjs in workerd, and
// the server's tools (tools.js) as `docker compose exec afterwrd owner|recover|new-group` reach them. Each site gets a
// key its objects' calls carry (OUTBOX_KEY: src/sqlite.js), kept in sites.json, and the tools carry it too, so
// owner and recover work on the site's database.
//   node selfhosttools.mjs   (from test/e2e; OUT is its output folder)
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WORKER = fileURLToPath(new URL("../..", import.meta.url));
const OUT = resolve(process.env.OUT ?? "out");
const HOST = "ann.example.com";
const GROUP = "walkers.example.com";
const PORT = 8791;
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };

const build = join(OUT, "selfhost-build");
const data = join(OUT, "selfhost-data");
const run = mkdtempSync(join(tmpdir(), "afterwrd-")); // a Unix socket's path has to be short
const socket = join(run, "tools.sock");
rmSync(data, { recursive: true, force: true });
mkdirSync(data, { recursive: true });
execFileSync("node", [join(WORKER, "selfhost/build.mjs"), build], { cwd: WORKER, stdio: ["ignore", "ignore", "inherit"] });
// A server set up before sites had a key for their objects: sites.json without one.
writeFileSync(join(data, "sites.json"), JSON.stringify({ sites: [{ host: HOST }] }));

// workerd itself, not node_modules/.bin's wrapper, which doesn't pass serve.mjs's SIGTERM on to it.
const workerd = await import("workerd");
const env = { ...process.env, AFTERWRD_DATA: data, AFTERWRD_BUILD: build, AFTERWRD_LISTEN: `127.0.0.1:${PORT}`,
  AFTERWRD_RUN: run, WORKERD: workerd.default.default ?? workerd.default };
let log = "";
const server = spawn("node", [join(WORKER, "selfhost/serve.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
server.stdout.on("data", (chunk) => { log += chunk; });
server.stderr.on("data", (chunk) => { log += chunk; });

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Asks the tools on their socket, as afterwrd.mjs does: {status, body}. */
const tools = (path, body) => new Promise((done) => {
  const req = request({ socketPath: socket, path, method: body ? "POST" : "GET", headers: { Host: "tools" }, timeout: 30_000 }, (res) => {
    let text = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => { text += chunk; });
    res.on("end", () => { let parsed = {}; try { parsed = JSON.parse(text); } catch {} done({ status: res.statusCode, body: parsed, text }); });
  });
  req.on("error", (error) => done({ status: 0, body: {}, text: error.message }));
  req.end(body ? JSON.stringify(body) : undefined);
});
/** A visit to a site on this server, through its router. */
const visit = (host, path) => new Promise((done) => {
  const req = request({ host: "127.0.0.1", port: PORT, path, headers: { Host: host }, timeout: 10_000 }, (res) => {
    res.resume();
    done(res.statusCode);
  });
  req.on("error", () => done(0));
  req.end();
});
async function waitFor(what, test, seconds = 60) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await test()) return true;
    await sleep(500);
  }
  console.log(`FAIL  ${what} didn't happen in ${seconds} seconds\n${log.slice(-2000)}`);
  return false;
}
const sites = () => JSON.parse(readFileSync(join(data, "sites.json"), "utf8")).sites;

try {
  await waitFor("the tools listening", async () => existsSync(socket) && (await tools("/sites")).status === 200);
  const key = sites()[0].outboxKey;
  check("a site listed before it had a key for its objects gets one, kept in sites.json", /^[\w-]{43}$/.test(key ?? ""));
  const config = readFileSync(join(build, "config.capnp"), "utf8");
  check("…which the site has as OUTBOX_KEY, and the tools have too",
    config.includes(`(name = "OUTBOX_KEY", text = ${JSON.stringify(key)})`) && config.split(key).length - 1 === 2);
  check("…and which the server's log never shows", !log.includes(key));
  check("the site answers", await waitFor("the site answering", async () => (await visit(HOST, "/_auth/login")) === 200));

  const made = await tools("/owner", { host: HOST, name: "Ann Example" });
  check("owner makes the site's owner, with a link for her device", made.status === 200 && made.body.name === "Ann Example"
    && new RegExp(`^https://${HOST.replace(/\./g, "\\.")}/_auth/device/[\\w-]{43}$`).test(made.body.link ?? ""), made.text.slice(0, 200));
  const again = await tools("/owner", { host: HOST, name: "Sam Taylor" });
  check("…and won't make a second owner", again.status === 409, again.text.slice(0, 200));
  const another = await tools("/owner", { host: HOST });
  check("owner with no name gives a link for another device", another.status === 200 && another.body.link !== made.body.link,
    another.text.slice(0, 200));
  const back = await tools("/recover", { host: HOST });
  check("recover signs every device out and gives a link to get back in", back.status === 200 && /\/_auth\/device\//.test(back.body.link ?? ""),
    back.text.slice(0, 200));
  const waiting = await tools("/owner", { host: HOST });
  check("…and until it's used, owner won't make another device link", waiting.status === 409, waiting.text.slice(0, 200));

  // A group made with the server's command (afterwrd.mjs new-group) gets its own key too.
  const group = spawn("node", [join(WORKER, "selfhost/afterwrd.mjs"), "new-group", GROUP], { env, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  group.stdout.on("data", (chunk) => { said += chunk; });
  group.stderr.on("data", (chunk) => { said += chunk; });
  const ended = await new Promise((done) => group.on("exit", done));
  const listed = sites().find((s) => s.host === GROUP);
  check("new-group starts a group's site with its own key for its objects", ended === 0 && /^[\w-]{43}$/.test(listed?.outboxKey ?? "")
    && listed.outboxKey !== key && listed.outboxKey !== listed.key, said.slice(-300));
  check("…and both sites still answer", (await visit(GROUP, "/_group/ping")) === 200 && (await visit(HOST, "/_auth/login")) === 200);
  check("…and the tools still work on the person's site", (await tools("/recover", { host: HOST })).status === 200);
} finally {
  server.kill("SIGTERM");
  await new Promise((done) => { server.on("exit", done); setTimeout(done, 10_000); });
  rmSync(run, { recursive: true, force: true });
}

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} failed` : `All ${results.length} passed`);
process.exit(failed ? 1 : 0);
