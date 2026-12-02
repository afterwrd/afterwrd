// Mentions (docs/mentions-plan.md): @Ann Example in a post or comment tells Ann, and @here in a group tells everyone in
// it. Signed posts and comments say who they mention by identity (records.js pickedMentions).
import { says } from "../public/static/records.js";

export { says };

export const MAX_MENTIONS = 10;

/** @typedef {{ name: string, origin: string }} Mention */

