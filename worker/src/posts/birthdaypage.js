// The owner's birthday page (owner/admin.js routes it), and the two calls its script makes (public/static/birthdaypage.js):
//   GET  /_admin/birthday            the page: the choices, and what's said now
//   POST /_admin/birthday            the choices (day, month, share, post): a form
//   GET  /_admin/birthday/to-sign    what a browser that signs for the owner should sign now
//   POST /_admin/birthday/sign       its signed say-so (birthdays.js keepBirthday)
import { birthdayChoice, birthdaySigned, birthdayToSign, keepBirthday, saveBirthday } from "./birthdays.js";
import { headerMe } from "../owner/ownerheader.js";
import { birthdayPage } from "../views/birthday.js";
import { messagePage } from "../views/pages.js";
import { htmlResponse, json, pageData, Refusal, readJson } from "../base/util.js";

/**
 * GET /_admin/birthday (the page), POST /_admin/birthday (the choices: day, month, share, post) and POST
 * /_admin/birthday/sign (a browser's signed say-so: keepBirthday).
 * @param {Request} request @param {Env} env @param {URL} url @param {any} owner
 */
export async function handleBirthday(request, env, url, owner) {
  const db = env.DB;
  // What the page signs once the owner has saved their choices (static/birthdaypage.js).
  if (url.pathname === "/_admin/birthday/to-sign") {
    if (request.method !== "GET") return new Response("Not found", { status: 404 });
    return json({ bytes: await birthdayToSign(db) });
  }
  if (url.pathname === "/_admin/birthday/sign") {
    if (request.method !== "POST") return new Response("Not found", { status: 404 });
    try {
      await keepBirthday(env, await readJson(request));
    } catch (error) {
      if (error instanceof Refusal) return json({ error: error.message }, error.status);
      throw error;
    }
    return json({ ok: true });
  }
  if (request.method === "GET") {
    const [choice, signed] = await Promise.all([birthdayChoice(db), birthdaySigned(db)]);
    return htmlResponse(birthdayPage(pageData(env, { choice, signed: Boolean(signed), me: await headerMe(db, owner) })));
  }
  if (request.method !== "POST") return new Response("Not found", { status: 404 });
  try {
    await saveBirthday(db, await request.formData().catch(() => new FormData()), request.cf?.timezone);
  } catch (error) {
    if (error instanceof Refusal) return htmlResponse(messagePage(error.message, { href: "/_admin/birthday", label: "Go back" }), 400);
    throw error;
  }
  return Response.redirect(`${url.origin}/_admin/birthday`, 303);
}
