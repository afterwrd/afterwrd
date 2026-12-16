// afterwrd on its own server: the release's code (index.js, bundled exactly as for Cloudflare), whose site object
// holds the database just as it does on Cloudflare (src/base/sqlite.js; docs/site-object-plan.md). Every other binding
// comes from workerd's config (config.mjs).
import site, { MediaStore, Outbox } from "./index.js";

export { MediaStore, Outbox };

export default {
  fetch: (request, env, ctx) => site.fetch(request, env, ctx),
};
