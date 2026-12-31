// The server's own tools (afterwrd.mjs, run with `docker compose exec afterwrd …`): making the owner, a link to add a
// device, and getting back in after losing every device. It listens only inside the container (config.mjs), and passes
// each command to the site itself, in the object that holds it (the site's Outbox named "site"), which does it with its own
// code (src/owner/servertools.js).
//   env.SITES  {"<host>": ["<object binding>", "<key>"]} for each person's site: its objects, and the key every call to
//              them carries (its OUTBOX_KEY: serve.mjs)
//   POST /owner   {host, name?}  makes `name` the owner of a new site, or (no name) a link for another device
//   POST /recover {host}         signs every device out; the link it gives makes a passkey that replaces the others
//   GET  /sites                  the sites this server runs now

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const sites = env.SITES;
    if (request.method === "GET" && url.pathname === "/sites") return json({ sites: Object.keys(sites) });
    const tool = { "/owner": "owner", "/recover": "recover" }[url.pathname];
    if (request.method !== "POST" || !tool) return json({ error: "Not found." }, 404);
    const body = await request.json().catch(() => ({}));
    const host = String(body.host ?? "").toLowerCase();
    if (!Object.hasOwn(sites, host)) return json({ error: `There's no person's site at ${host || "that address"} on this server.` }, 404);
    const [objects, key = ""] = sites[host];
    const site = env[objects].get(env[objects].idFromName("site"));
    const told = await site.serverTool(key, tool, `https://${host}`, { name: body.name });
    return json(told, told.error ? 409 : 200);
  },
};
