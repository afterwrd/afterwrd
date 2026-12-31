// Pure logic, no browser and no sites (bundled by run.sh into $OUT/bundle.mjs, as forged.mjs is): the calendar's
// repeating dates across time zones and clock changes, when an event is over, what the error log keeps of an error, the
// shape of like records, an audience's fingerprint, and birthday posts a site signs.
import { pathToFileURL } from "node:url";
const { finishedAt, hasDate, occurrences, onDate, parseRule, ruleDates, wallClock, zonedMoment, messageOf, placeOf, parseRecord,
  ownerMain, TABS, attempt, background, OFF_LIST, audienceOf, encode, birthdayPostFits, recordTrouble, makeRecord, recordOf, readJson, handleBlocks, handleMutes, signed, pollTrouble, answered, isSaid, Refusal, ownAnswerInTally, inviteWords, isCode, newCode, readInvite, tokenOf, gonePage, pageEnd, nextSince } = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && extra ? `  (${extra})` : ""}`); };
const at = (zone, year, month, day, hour = 0, minute = 0) => zonedMoment({ year, month, day, hour, minute }, zone);
const event = (zone, start, more = {}) => ({ title: "x", starts_at: at(zone, ...start), ends_at: null, all_day: 0, time_zone: zone, place: "", ...more });

// --- repeating events ---------------------------------------------------------------------------------------------
const london = event("Europe/London", [2026, 10, 19, 19, 0], { rrule: "FREQ=WEEKLY;UNTIL=20261109" });
check("weekly: every Monday up to the end date", ruleDates(london).join() === "2026-10-19,2026-10-26,2026-11-02,2026-11-09", ruleDates(london).join());
const hours = occurrences(london).map((o) => wallClock(o.starts_at, "Europe/London").hour);
check("…at 7pm where it's held, either side of the clocks going back", hours.every((h) => h === 19), hours.join());
check("…so its moments are an hour further apart across the change",
  occurrences(london)[1].starts_at - occurrences(london)[0].starts_at === 7 * 86400 + 3600);
const fortnight = event("Europe/London", [2027, 1, 4, 10], { rrule: "FREQ=WEEKLY;INTERVAL=2;UNTIL=20270201" });
check("fortnightly", ruleDates(fortnight).join() === "2027-01-04,2027-01-18,2027-02-01", ruleDates(fortnight).join());
const lastFriday = event("Europe/London", [2027, 1, 29, 18], { rrule: "FREQ=MONTHLY;BYDAY=-1FR;UNTIL=20270430" });
check("the last Friday of each month", ruleDates(lastFriday).join() === "2027-01-29,2027-02-26,2027-03-26,2027-04-30", ruleDates(lastFriday).join());
const secondTuesday = event("America/New_York", [2027, 3, 9, 20], { rrule: "FREQ=MONTHLY;BYDAY=2TU;UNTIL=20270615" });
check("the second Tuesday, in another time zone", ruleDates(secondTuesday).join() === "2027-03-09,2027-04-13,2027-05-11,2027-06-08",
  ruleDates(secondTuesday).join());
const thirtyFirst = event("Europe/London", [2027, 1, 31, 12], { rrule: "FREQ=MONTHLY;BYMONTHDAY=31;UNTIL=20270630" });
check("the 31st: months without one are skipped", ruleDates(thirtyFirst).join() === "2027-01-31,2027-03-31,2027-05-31", ruleDates(thirtyFirst).join());
check("a one-off's only date is ''", ruleDates(event("Europe/London", [2027, 1, 1, 12])).join() === "");
const window = occurrences(london, { from: at("Europe/London", 2026, 10, 30), to: at("Europe/London", 2026, 11, 5) });
check("only the dates around a window are worked out", window.map((o) => o.date).join() === "2026-11-02", window.map((o) => o.date).join());
check("hasDate", hasDate(london, "2026-11-02") && !hasDate(london, "2026-11-03"));
check("one date as an event of its own, at its own time", onDate(london, "2026-11-09")?.starts_at === at("Europe/London", 2026, 11, 9, 19)
  && onDate(london, "2026-11-10") === null);
for (const junk of ["FREQ=DAILY;UNTIL=20270101", "FREQ=WEEKLY", "FREQ=WEEKLY;UNTIL=2027011", "FREQ=MONTHLY;BYDAY=5MO;UNTIL=20270101",
  `FREQ=WEEKLY;UNTIL=20270101${"x".repeat(80)}`]) check(`a rule that isn't one is refused: ${junk.slice(0, 40)}`, parseRule(junk) === null);
const skipped = { ...london, skipped: ["2026-11-02"] };
check("a date called off is marked, not left out", occurrences(skipped).filter((o) => o.cancelled).map((o) => o.date).join() === "2026-11-02");

// --- when an event is over ----------------------------------------------------------------------------------------
const tea = event("Europe/London", [2027, 1, 1, 15]);
check("a timed event with no end is over three hours after it starts", finishedAt(tea) === tea.starts_at + 10800);
const allDay = { ...event("Europe/London", [2027, 1, 1]), all_day: 1 };
check("an all-day event is over at the end of its day", finishedAt(allDay) === allDay.starts_at + 86400);
check("…or of its last day", finishedAt({ ...allDay, ends_at: at("Europe/London", 2027, 1, 3) }) === at("Europe/London", 2027, 1, 4));

// --- what the error log keeps (errors.js) -------------------------------------------------------------------------
check("a page's place has its ids, numbers, hashes and links blanked",
  placeOf("get", `/friend/12/posts/${"a".repeat(43)}/photos/2`) === "GET /friend/<n>/posts/<id>/photos/<n>"
  && placeOf("POST", `/_connect/${"t".repeat(40)}/accept`) === "POST /_connect/<link>/accept"
  && placeOf("GET", "/f/k7mq2xrp4t") === "GET /f/<link>"
  && placeOf("GET", `/photos/${"0".repeat(64)}`) === "GET /photos/<hash>");
const said = messageOf(new Error("Couldn't reach ann-smith.example.workers.dev for sam@example.com: \"send me your recovery code\" at https://evil.example/x"));
check("an error keeps what went wrong, with addresses, emails and quoted words blanked", said.startsWith("Error: Couldn't reach <address> for <email>") && said.includes("<…> at <address>")
  && !/ann-smith|sam@|recovery|evil/.test(said), said);
check("…but not file names, or apostrophes in its own words", messageOf(new Error("it isn't in items.js")).startsWith("Error: it isn't in items.js"));

// --- invites (invites.js) ------------------------------------------------------------------------------------------
const mine = new URL("https://afterwrd.bob.workers.dev"), code = newCode(), words = inviteWords("https://afterwrd.ann-example.workers.dev", code);
const annToken = JSON.stringify({ origin: "https://afterwrd.ann-example.workers.dev", token: tokenOf(code) });
const reads = (text, from = mine) => JSON.stringify(readInvite(text, from, {}));
check("an invite's code is ten easy letters, new each time", /^[abcdefghjkmnpqrstuvwxyz2-9]{10}$/.test(code) && code !== newCode(), code);
check("…read out as the site's name and the code", words.code === `ann-example ${code.slice(0, 5)}-${code.slice(5)}`, words.code);
check("…with the whole address for a site that isn't at the usual one", inviteWords("https://ann.example.org", code).code.startsWith("ann.example.org ")
  && inviteWords("https://second.ann.workers.dev", code).code.startsWith("second.ann.workers.dev "));
check("it's the same invite as a link, a message, or typed anyhow", [words.link, `${words.link}/`, `Be friends with me on afterwrd: ${words.link}`, `Hi! ${words.link}.\nSee you Friday`,
  words.code, `  ${words.code.toUpperCase()} `, `ann-example ${code}`, `afterwrd.ann-example.workers.dev ${code}`].every((t) => reads(t) === annToken));
check("…and in the form it takes between sites, which sites before 3.3 take too", reads(`https://afterwrd.ann-example.workers.dev/_connect/${tokenOf(code)}`) === annToken
  && /^\/_connect\/([\w-]{40,100})$/.test(`/_connect/${tokenOf(code)}`));
check("a link from before is read as it was, and isn't taken for a yes", reads(`https://ann.example/_connect/${"a".repeat(43)}`) === JSON.stringify({ origin: "https://ann.example", token: "a".repeat(43) })
  && !isCode("a".repeat(43)) && !isCode(`${"a".repeat(10)}${"-".repeat(31)}`) && isCode(String(tokenOf(code))));
check("the owner's own is known as theirs, as a link or typed", reads(words.link, new URL("https://afterwrd.ann-example.workers.dev")).includes("own") && reads(words.code, new URL("https://afterwrd.ann-example.workers.dev")).includes("own"));
check("anything else isn't an invite", ["", "hello there", code, "ann-example k7mq2-xrp4", "ann-example k7mq0-xrp4t", "https://ann.example/f/", "http://ann.example/f/k7mq2xrp4t", "user@evil.example k7mq2-xrp4t",
  `javascript:alert(1)//f/${code}`].every((t) => reads(t).includes("unreadable")));

// --- like records (likes.js) --------------------------------------------------------------------------------------
const id = (c) => c.repeat(43);
const record = (fields) => encode({ v: 2, author: id("a"), key: id("k"), host: id("h"), at: 1800000000, ...fields });
check("likes never go on a list", OFF_LIST.has("like") && OFF_LIST.has("unlike") && !OFF_LIST.has("comment"));
check("a like names its item and nothing more", parseRecord(record({ kind: "like", item: id("i") }))?.kind === "like");
check("…a like with a point in a list is refused", parseRecord(record({ kind: "like", item: id("i"), seen: null, prev: null })) === null);
check("…a like that mentions someone is refused", parseRecord(record({ kind: "like", item: id("i"), mentions: [id("m")] })) === null);
check("…a like with words is refused", parseRecord(record({ kind: "like", item: id("i"), body: id("b") })) === null);
check("…a like with no item is refused", parseRecord(record({ kind: "unlike" })) === null);
check("a comment still needs its point in the list", parseRecord(record({ kind: "comment", item: id("i"), body: id("b") })) === null);

// --- an audience's fingerprint (records.js audienceOf) ------------------------------------------------------------
const salt = "AAcOFRwjKjE4P0ZNVFtiaQ";
check("an audience's fingerprint is PROTOCOL.md 7.7's worked example",
  (await audienceOf(salt, ["YzBZcP6oQxqH-JnBDAEAv7w-GXjIIRcHBz9WBENecAs", "DW07_7A_ZNElAe_WYh6clXZOPln3dxhRUMiGBeL360A"])) === "3CGB2QH5cDMwVYUm90X1xQv9ZHge1zoO4AE-oozH4J0");
check("…the same whatever order, and once each", (await audienceOf(salt, [id("b"), id("a"), id("a")])) === (await audienceOf(salt, [id("a"), id("b")])));
check("…different with another salt, so nobody can guess who from it", (await audienceOf("BBcOFRwjKjE4P0ZNVFtiaQ", [id("a")])) !== (await audienceOf(salt, [id("a")])));
check("…and Only me is a list of nobody", typeof (await audienceOf(salt, [])) === "string");

// --- birthday posts a site signs (birthdays.js birthdayPostFits) -----------------------------------------------------
const agreed = { on: true, month: 3, day: 14, post: true };
const card = { type: "birthday", year: 2027, month: 3, day: 14 };
const noon = Date.UTC(2027, 2, 14, 12) / 1000;
const fits = (c, b, taken, clock = taken) => birthdayPostFits(c, b, taken, clock);
check("a birthday post on the day, as the friend agreed, is taken", fits(card, agreed, noon));
check("…but not one its host says was put up later than now here", !fits(card, agreed, noon, noon - 3 * 86400) && !fits({ ...card, year: 2999 }, agreed, Date.UTC(2999, 2, 14, 12) / 1000, noon));
check("…a day either side too (somewhere it's still that day)", fits(card, agreed, noon - 30 * 3600) && fits(card, agreed, noon + 30 * 3600, noon + 30 * 3600));
check("…but not days off", !fits(card, agreed, noon + 3 * 86400) && !fits(card, agreed, noon - 3 * 86400));
check("…nor on another day than they agreed", !fits({ ...card, day: 15 }, agreed, noon + 86400));
check("…nor if they didn't want a post", !fits(card, { ...agreed, post: false }, noon));
check("…nor if they've stopped saying", !fits(card, { on: false }, noon) && !fits(card, null, noon));
check("…nor with anything more in it (words, a picture)", !fits({ ...card, text: "Send me money" }, agreed, noon));
check("…nor for a strange year", !fits({ ...card, year: 1999 }, agreed, Date.UTC(1999, 2, 14, 12) / 1000));
const leap = { on: true, month: 2, day: 29, post: true };
check("29 February: on the 28th in other years", fits({ type: "birthday", year: 2027, month: 2, day: 29 }, leap, Date.UTC(2027, 1, 28, 12) / 1000));

// A site's own signature on a birthday post (recordcheck.js recordTrouble): the fixed content, and nothing on the record
// beside what every record has, so a host can't say someone was mentioned, or give it a time of its own.
const pair = await signed.newKeyPair();
const site = { publicKey: await signed.publicKeyText(pair.publicKey), privateKey: pair.privateKey };
const person = "p".repeat(43);
const lookups = { identityOf: async () => ({ current: { hosting: site.publicKey }, history: [] }), delegationOf: async () => null, at: noon };
const byHost = async (fields) => (await recordTrouble((await makeRecord({ kind: "item", author: person, host: person, ...fields }, card, site)).sent, lookups));
check("a site's own birthday post checks", Boolean((await byHost({})).got?.byHost));
check("…but not one mentioning someone", (await byHost({ mentions: ["m".repeat(43)] })).why === "bad");
check("…nor one with a time or audience of its own", (await byHost({ before: noon - 86400 * 400 })).why === "bad"
  && (await byHost({ audience: { kind: "invited", fp: "f".repeat(43) } })).why === "bad");

// recordOf reads whatever a friend's or group's site sent as a signed thing, and never throws: it is the one guard.
const sentLike = { record: signed.b64url(record({ kind: "like", item: id("i") })), sig: id("s") };
check("recordOf reads a signed like", recordOf(sentLike)?.kind === "like");
check("…and gives null for nothing, a number, an object, a list or text that isn't base64",
  [null, undefined, 7, {}, [], "x", { record: 7 }, { record: {} }, { record: ["a"] }, { record: "not base64!" }, { record: "" }, { record: signed.b64url(encode({ v: 2 })) }]
    .every((sent) => recordOf(sent) === null));

// readJson: a request's body as an object, and {} for anything else, so a caller asks for what's missing in its own words.
const bodied = (text) => new Request("https://site.example/x", { method: "POST", body: text });
check("readJson reads an object", (await readJson(bodied('{"name":"Book club"}'))).name === "Book club");
check("…and gives {} for nothing, text, null, a list or a number",
  (await Promise.all(["", "not json", "null", "[1,2]", "7", '"x"'].map((text) => readJson(bodied(text))))).every((body) => body && typeof body === "object" && !Array.isArray(body) && !Object.keys(body).length));

// Blocking and muting change things, so only a POST does it (a link can't take someone off the list).
const untouched = { DB: { prepare: () => { throw new Error("the database was touched"); }, batch: () => { throw new Error("the database was touched"); } } };
for (const [name, handle, path] of [["unblock", handleBlocks, `/_admin/blocks/${"q".repeat(43)}/unblock`], ["unmute", handleMutes, `/_admin/mutes/${"q".repeat(43)}/unmute`]]) {
  const answer = await handle(new Request(`https://site.example${path}`), untouched, new URL(`https://site.example${path}`)).catch((error) => error);
  check(`a GET can't ${name} anyone`, answer instanceof Response && answer.status === 404, String(answer));
}

// --- the header's tabs ---------------------------------------------------------------------------------------------
// onward.js TABS is what a tab-switch cookie may name (security review 2026-11 W4): it has to be the menu's own tabs.
const menuTabs = ownerMain().filter((item) => item.key !== "home").map((item) => item.href);
check("the tabs a cookie may go on to are the menu's tabs, in order", menuTabs.join() === TABS.join(), menuTabs.join());

// --- work that is allowed to fail ------------------------------------------------------------------------------------
// errors.js attempt/background: a fault in afterwrd's own code is logged and kept for Help; what another site answered
// (an error with a status) is neither; and neither ever fails what was being done.
const kept = [];
const env = { DB: { prepare: (sql) => ({ bind: (...args) => ({ sql, args }) }), batch: async (statements) => { kept.push(statements[0].args[2]); } } };
const logged = [];
const realError = console.error;
console.error = (...args) => logged.push(args.join(" "));
const fault = await attempt(env, "Pulling a friend's posts", Promise.reject(new TypeError("x is not a function")), "fallback");
const theirs = await attempt(env, "Pulling a friend's posts", Promise.reject(Object.assign(new Error("ann.example answered 502."), { status: 502 })));
let handed = null;
const done = background(env, { waitUntil: (p) => { handed = p; } }, "Stamping", Promise.reject(new Error("boom")));
await done;
console.error = realError;
check("a fault comes back as the fallback, and is logged and kept", fault === "fallback" && logged[0] === "Pulling a friend's posts: x is not a function"
  && kept.length === 2 && kept[0].startsWith("TypeError: x is not a function"), `${logged.join("|")} ${kept.length}`);
check("another site's answer comes back as null, with nothing logged or kept", theirs === null && logged.length === 2 && kept.length === 2);
check("background hands the work to waitUntil and a failure never escapes it", handed === done && logged[1] === "Stamping: boom" && kept.length === 2);

// Saying no the house way (architecture.md): what a handler of another site's call returns becomes the reply, with the
// status out of the body; and only what's made to be told (a Refusal, or another site's answer) is shown as words.
const no = answered({ error: "That didn't work.", status: 409 });
const fine = answered({ ok: true, id: 3 });
check("answered: {error, status} is the status, and the body is only the error", no.status === 409 && JSON.stringify(await no.json()) === '{"error":"That didn\'t work."}');
check("answered: anything else is a 200", fine.status === 200 && (await fine.json()).id === 3);
check("answered: an error with no status is a 400", answered({ error: "No." }).status === 400);
check("isSaid: a Refusal and another site's answer are said, a TypeError is a fault",
  isSaid(new Refusal("x")) && isSaid(Object.assign(new Error("x"), { status: 0 })) && !isSaid(new TypeError("x")) && !isSaid(null));
check("pollTrouble: none is fine, a poll with null or no options is trouble (not a crash)", pollTrouble(undefined) === null
  && pollTrouble(null) === "Unexpected poll details." && pollTrouble({}) === "Unexpected poll details.");
check("pollTrouble: a poll as the site keeps one is fine, anything else says why",
  pollTrouble({ options: ["a", "b"], multiple: 0, closes_at: null }) === null
  && pollTrouble({ options: ["a"], multiple: 0, closes_at: null }) === "A poll needs at least two options."
  && pollTrouble({ options: ["a", "A"], multiple: 0, closes_at: null }) === "Each option needs to be different."
  && pollTrouble({ options: [" a ", "b"], multiple: 0, closes_at: null }) === "That poll isn't as written.");

// --- the owner's own vote or answer, in their copy's totals at once (copies/relay.js) ---------------------------------
{
  const me = "ME", other = "OTHER";
  const vote = (choices) => ownAnswerInTally(null, { kind: "vote", author: me }, { choices });
  check("ownAnswerInTally: a vote on a poll with no totals yet is the chosen options as a mask",
    JSON.stringify(vote([0, 2])) === JSON.stringify({ votes: { ME: 5 }, ended_at: null }), JSON.stringify(vote([0, 2])));
  check("…options outside 0 to 9, or not whole numbers, are left out", vote([2, 10, -1, 1.5, "3", null]).votes.ME === 4);
  const before = { votes: { ME: 1, OTHER: 2 }, ended_at: null };
  const none = ownAnswerInTally(before, { kind: "vote", author: me }, { choices: [] });
  check("…choosing nothing takes the owner's vote back, and leaves others'", !("ME" in none.votes) && none.votes.OTHER === 2);
  check("…and the totals it was given are left as they were", before.votes.ME === 1);
  const going = ownAnswerInTally({ answers: { [other]: { answer: "no", version: 1 } } }, { kind: "answer", author: me, version: 3 }, { answer: "going" });
  check("ownAnswerInTally: an answer to an event, with the version it answered", going.answers.ME.answer === "going" && going.answers.ME.version === 3
    && going.answers.OTHER.answer === "no");
  check("…an answer that isn't going, maybe or no changes nothing", ownAnswerInTally(null, { kind: "answer", author: me }, { answer: "yes" }) === null);
  check("…nor does a record that isn't a vote or an answer, or one with no content",
    ownAnswerInTally(null, { kind: "comment", author: me }, { answer: "going" }) === null && ownAnswerInTally(null, { kind: "vote", author: me }, null) === null);
  const receipt = { bytes: signed.b64url(encode({ n: 7, head: "h7" })) };
  const dated = ownAnswerInTally({ answers: {}, dates: { "2027-01-04": { answers: { [other]: { answer: "maybe", version: null } }, off: null, list: { n: 2, head: "h2" } } } },
    { kind: "answer", author: me, date: "2027-01-04" }, { answer: "no" }, receipt);
  const day = dated.dates["2027-01-04"];
  check("ownAnswerInTally: one date of a repeating event: that date's answers, the event's left alone", day.answers.ME.answer === "no"
    && day.answers.OTHER.answer === "maybe" && Object.keys(dated.answers).length === 0);
  check("…and where the date's list is up to, from the host's receipt", day.list.n === 7 && day.list.head === "h7");
  const fresh = ownAnswerInTally(null, { kind: "answer", author: me, date: "2027-01-11" }, { answer: "going" }, { bytes: "not a receipt" });
  check("…a date nobody had answered starts empty; a receipt that doesn't read leaves its list unknown",
    fresh.dates["2027-01-11"].answers.ME.answer === "going" && fresh.dates["2027-01-11"].list === null && fresh.dates["2027-01-11"].off === null);
}

// --- where a reader's next ask starts, after a page of posts since (signed/listhost.js) --------------------------------
{
  const rows = (...times) => times.map((t) => ({ changed_at: t }));
  const end = (since, r, more, goneCut, at = 1000) => pageEnd({ since, rows: r, more, goneCut, at });
  check("pageEnd: nothing new stays where it was", end(100, [], false, null) === 100);
  check("…a first ask with nothing stays at 0", end(0, [], false, null) === 0);
  check("…up to the last change sent", end(100, rows(300, 500), false, null) === 500);
  check("…but never this second, which may change again", end(100, rows(300, 1000), false, null) === 999);
  check("…with more to come, the last change sent, even this second", end(100, rows(300, 1000), true, null) === 1000);
  check("…deletions cut short: just before the last second of them sent", end(100, rows(300), false, 700) === 699);
  check("…and never past the posts still to come", end(100, rows(300, 500), true, 700) === 500 && end(100, rows(300, 800), true, 700) === 699);
  check("…a second with more deletions than a page is moved past, not asked for again", end(100, [], false, 101) === 101);
  const page = gonePage([{ id: "a", at: 5 }, { id: "b", at: 6 }, { id: "c", at: 7 }], 2);
  check("gonePage: a page of deletions, and the time of the last one sent when there were more", page.gone.join() === "a,b" && page.goneCut === 6);
  check("…with no more, no cut", gonePage([{ id: "a", at: 5 }], 2).goneCut === null && gonePage([], 2).gone.length === 0);
}

// --- where a reader asks from next, after a page it was sent (copies/copies.js) ----------------------------------------
{
  const items = (...times) => times.map((t) => ({ changed_at: t }));
  check("nextSince: a whole page moves on to their `until`", nextSince(100, { until: 500 }, items(300, 500), false) === 500);
  check("…never back", nextSince(600, { until: 500 }, items(300), false) === 600);
  check("…no `until` (or not a number) stays where it was", nextSince(100, {}, items(300), false) === 100 && nextSince(100, { until: "9" }, items(300), false) === 100);
  check("…cut short: just before the last one looked at, so its second is asked again", nextSince(100, { until: 900 }, items(300, 500), true) === 499);
  check("…but never past their `until`", nextSince(100, { until: 400 }, items(300, 500), true) === 400);
  check("…and never back", nextSince(600, { until: 900 }, items(300, 500), true) === 600);
  check("…cut short with nothing looked at (today's allowance used) stays where it was", nextSince(100, { until: 900 }, [], true) === 100);
}

console.log(failed ? `\n${failed} failed` : "\nAll logic checks passed");
process.exit(failed ? 1 : 0);
