// A list of people the owner has set aside by key (blocks.js, mutes.js): the same three questions about it, and the same
// form to add someone or take them off. `table` is one of the two names below, never anything a person sends.
//   POST /_admin/<table>                     form: person, name, back: add someone
//   POST /_admin/<table>/<person>/<undo>     form: back: take them off
import { backPath } from "../owner/redirects.js";
import { ID_PATTERN, isId } from "../base/util.js";
import { ownPerson } from "../owner/owner.js";

const UNDO = { blocks: "unblock", mutes: "unmute" };

/** The name to keep for someone: the one the owner knows a friend by, else the one the page showed, else "Someone". */
export const shownName = (/** @type {{ name?: unknown } | null | undefined} */ friend, /** @type {FormData} */ form) =>
  String(friend?.name ?? form.get("name") ?? "Someone").slice(0, 100);

/** @param {"blocks" | "mutes"} table */
export function personList(table) {
  const undo = UNDO[table];
  if (!undo) throw new Error(`Not a list of people: ${table}`);
  const remove = new RegExp(String.raw`^/_admin/${table}/(${ID_PATTERN})/${undo}$`);
  return {
    /** Whether the owner here has this person on the list. @param {D1Database} db @param {unknown} person */
    async has(db, person) {
      return typeof person === "string" && Boolean(await db.prepare(`SELECT 1 FROM ${table} WHERE person = ?`).bind(person).first());
    },

    /** Which of `people` are on it. @param {D1Database} db @param {unknown[]} people */
    async among(db, people) {
      const list = [...new Set(people.filter((p) => typeof p === "string"))];
      if (!list.length) return new Set();
      const { results } = await db.prepare(`SELECT person FROM ${table} WHERE person IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(list)).all();
      return new Set(results.map((r) => String(r.person)));
    },

    /** Everyone on it, newest first, for Friends. @param {D1Database} db */
    all: async (db) => (await db.prepare(`SELECT person, name, created_at FROM ${table} ORDER BY created_at DESC`).all()).results,

    /**
     * The form: adds someone (`add` does that, and says where to go: a path on this site, or null for back) or takes them
     * off. Only a POST, and never the owner themselves.
     * @param {Request} request @param {any} env @param {URL} url
     * @param {(who: { person: string, form: FormData, back: string }) => Promise<string | null>} add
     */
    async handle(request, env, url, add) {
      if (request.method !== "POST") return new Response("Not found", { status: 404 });
      const form = await request.formData().catch(() => new FormData());
      const back = backPath(form, url, "/friend");
      const off = remove.exec(url.pathname);
      if (off) {
        await env.DB.prepare(`DELETE FROM ${table} WHERE person = ?`).bind(off[1]).run();
        return Response.redirect(`${url.origin}${back}`, 303);
      }
      if (url.pathname !== `/_admin/${table}`) return new Response("Not found", { status: 404 });
      const person = String(form.get("person") ?? "");
      if (!isId(person) || person === (await ownPerson(env.DB))) return Response.redirect(`${url.origin}${back}`, 303);
      return Response.redirect(`${url.origin}${(await add({ person, form, back })) ?? back}`, 303);
    },
  };
}
