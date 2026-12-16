// A group's members list (docs/signed-conversations.md, section 2, "A group's members"). It's a
// list like any item's, hosted by the group, with the group's own id as its id (and as its records' `item`), and the
// group's owner (its identity's `owner`) as its owner. Nobody is a member without their own signed `join`:
//   join      by the person joining (through an invite link): they're waiting, until…
//   approve   by an admin (about: their join): they're in
//   remove    by an admin (about: their join): a request declined, or a member removed (an admin only by the owner)
//   role      by the owner (about: a member's join; content {role: "admin" | "member"})
//   leave     by the member
//   close     by the owner
// The owner is always in, as its identity says, and never needs to join. An admin's action carries `role_at`, the
// point in this list at which they held the role, and is refused if their role has changed since (so an admin whose
// role was taken away can't act on what they saw before). The same rules decide what the group takes and what a reader
// accepts (lists.js).
//
// This file also says which rules judge which list (makeRules): the host taking a record, a site reading a list back,
// and a site moving in all ask it, so they can't choose differently.
// And who's an admin, as the owner's signed `role` records that come with a thread say (checkRoles), for a
// member's site reading the group's posts.
import { GroupRules, Rules } from "../signed/lists.js";
import { lookupsWith } from "../signed/identities.js";
import { checkRecord } from "../signed/recordcheck.js";
import { isId, now } from "../base/util.js";

const MAX_MEMBER_ENTRIES = 20_000;
const MEMBER_ENDINGS = 2_000; // leaves, removals and a close a full list still takes
const MEMBER_KINDS = new Set(["join", "approve", "remove", "role", "leave", "close"]);
const ROLES = new Set(["admin", "member"]);
const MAX_JOINS = 10; // asks to join by one person that nobody has decided on: each leave or removal needs a join before it

export class MemberRules extends Rules {
  constructor({ host, list, owner }) {
    super({ host, list, owner });
    this.most = MAX_MEMBER_ENTRIES + MEMBER_ENDINGS;
    this.readsContent = true; // a role is in its record's content
    /** @type {Map<string, { person: string, state: "waiting" | "in" | "out", n: number, counted?: boolean }>} join fp -> what became of it (counted: towards asking too often) */
    this.joins = new Map();
    /** @type {Map<string, { join: string, role: "admin" | "member" }>} person -> their newest join, and role */
    this.people = new Map();
    /** @type {Map<string, number>} person -> the entry that last changed their role or membership */
    this.changedAt = new Map();
    /** @type {Map<string, number>} person -> how many times they've asked to join */
    this.asked = new Map();
  }

  /** Someone's role now: "owner", "admin", "member", "waiting", or null. */
  roleOf(person) {
    if (person === this.owner) return "owner";
    const p = this.people.get(person);
    const state = p && this.joins.get(p.join)?.state;
    return state === "in" ? p.role : state === "waiting" ? "waiting" : null;
  }

  /** @param {{ record: any, fp: string, byHost?: boolean, content?: any }} got @param {number} taken @param {{ checkpointed?: number }} [options] @returns {string | null} */
  refuse({ record, fp, byHost, content }, taken, { checkpointed = 0 } = {}) {
    const n = this.n + 1;
    // Leaving, removing and closing are always possible, even on a full list: each needs someone in or asking, so
    // they can't run on far past it.
    const ending = ["leave", "remove", "close"].includes(record.kind);
    if (n > MAX_MEMBER_ENTRIES + (ending ? MEMBER_ENDINGS : 0)) return "This group's list is as long as it gets.";
    if (this.byFp.has(fp)) return "duplicate";
    if (record.host !== this.host || record.item !== this.list) return "That belongs somewhere else.";
    if (!MEMBER_KINDS.has(record.kind) || byHost) return "That isn't something a group's members list holds.";
    if (this.closed) return "This group is closed.";
    const out = this.order({ record, byHost }, n, checkpointed);
    if (out) return out;
    const actor = this.roleOf(record.author);
    if (record.kind === "join") {
      if (actor === "owner") return "The owner is in already.";
      // Asking again while still waiting replaces the earlier request (the group may have stopped showing it to its
      // admins: a week unanswered).
      if (actor && actor !== "waiting") return "You're in already.";
      // So nobody can fill the list up by asking again and again unanswered (joins decided on don't count: each needs
      // an admin's say, so the group holds those back itself).
      if ((this.asked.get(record.author) ?? 0) >= MAX_JOINS) return "You've asked to join this group too many times.";
      return null;
    }
    if (record.kind === "leave") {
      if (actor === "owner") return "The owner can't leave: close the group instead.";
      return actor ? null : "You aren't in this group.";
    }
    if (record.kind === "close") return actor === "owner" ? null : "Only the group's owner can close it.";
    // An admin's (or the owner's) decision about someone's join.
    if (actor !== "owner" && actor !== "admin") return "Only the group's admins can do that.";
    if (actor === "admin") {
      const at = record.role_at;
      if (!at || at.n >= n || (at.n >= checkpointed && this.heads.get(at.n) !== at.h)) return "That says it saw something this list never was.";
      if ((this.changedAt.get(record.author) ?? 0) > at.n) return "Your role has changed since.";
    }
    const target = this.joins.get(record.about);
    if (!target || target.state === "out") return "They aren't in this group, or asking.";
    const targetRole = this.roleOf(target.person);
    if (record.kind === "approve") return target.state === "waiting" ? null : "They're in already.";
    if (record.kind === "remove") return targetRole === "admin" && actor !== "owner" ? "Only the group's owner can remove an admin." : null;
    // role
    if (actor !== "owner") return "Only the group's owner can make admins.";
    if (target.state !== "in") return "Let them in first.";
    if (!ROLES.has(content?.role)) return "That isn't a role.";
    return null;
  }

  async add(entry) {
    const head = await super.add(entry);
    const { record, content, fp } = entry;
    if (!record) return head;
    const n = this.n;
    if (record.kind === "join") {
      const earlier = this.people.get(record.author);
      if (earlier && this.joins.get(earlier.join)?.state === "waiting") this.joins.get(earlier.join).state = "out";
      this.joins.set(fp, { person: record.author, state: "waiting", n, counted: true });
      this.asked.set(record.author, (this.asked.get(record.author) ?? 0) + 1);
      this.people.set(record.author, { join: fp, role: "member" });
      this.changedAt.set(record.author, n);
    } else if (record.kind === "leave") {
      const p = this.people.get(record.author);
      if (p && this.joins.get(p.join)) this.joins.get(p.join).state = "out";
      this.changedAt.set(record.author, n);
    } else if (["approve", "remove", "role"].includes(record.kind)) {
      const target = this.joins.get(record.about);
      if (target) {
        if (record.kind === "approve") target.state = "in";
        if (record.kind === "remove") target.state = "out";
        // A join someone decided on (let in, or turned down) no longer counts towards asking too often: only asking
        // again unanswered does, so the group's admins can always let someone in again.
        if ((record.kind === "approve" || record.kind === "remove") && target.counted) {
          target.counted = false;
          this.asked.set(target.person, Math.max(0, (this.asked.get(target.person) ?? 0) - 1));
        }
        if (record.kind === "role" && ROLES.has(content?.role)) this.people.get(target.person).role = content.role;
        this.changedAt.set(target.person, n);
      }
    }
    return head;
  }
}

/**
 * The rules that judge `list`, hosted by `host`: a group's members list (its id is the host's own) goes by MemberRules,
 * a post in a group (`group`: lists.js GroupRules) by GroupRules, anything else by Rules. `owner`: the list's writer.
 * The one place this is decided, so a host can't take what a reader would refuse.
 */
export function makeRules({ host, list, owner = null, group = null }) {
  if (list === host) return new MemberRules({ host, list, owner });
  return group ? new GroupRules({ host, list, owner, group }) : new Rules({ host, list, owner });
}

/**
 * Who's an admin, as the owner's signed `role` records the group sent with a thread say (`roles`: {person: {join, role}},
 * each as signed): the owner made their `join` an admin. Readers take the group's word that they still were when they
 * acted (the group checks that, by the members list's `role_at`).
 */
export async function checkRoles(env, group, owner, roles, delegations) {
  const admins = new Set();
  const lookups = { ...lookupsWith(env, delegations), at: now() };
  for (const [person, proof] of Object.entries(roles ?? {}).slice(0, 50)) {
    if (!isId(person)) continue;
    const join = await checkRecord(proof?.join, lookups);
    const role = await checkRecord(proof?.role, lookups);
    if (join && role && join.record.kind === "join" && join.record.author === person && join.record.host === group.identity
      && join.record.item === group.identity && role.record.kind === "role" && role.record.author === owner && role.record.host === group.identity
      && role.record.about === join.fp && role.content?.role === "admin") admins.add(person);
  }
  return admins;
}
