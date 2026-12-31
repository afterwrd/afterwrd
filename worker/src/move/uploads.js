// Rows sent up from the owner's own computer: the Facebook import's (importer.js), and a download from another site of
// theirs (move.js). Either could have come from anyone, or been changed on the way, so every value is checked here before
// it can reach a table, by one set of rules for both: a value suits its column or the whole batch is refused, and
// nothing unexpected (markup in a number, a made-up file address) can get to the pages.
import { POST_KEY_RE } from "../../public/static/activity.js";
import { SERVABLE_TYPES } from "../../public/static/import/schema.js";
import { HASH_RE } from "../base/media.js";
import { now, Refusal } from "../base/util.js";

const MAX_TEXT = 1_000_000; // the Facebook archive's own text (its posts can be long)
const MAX_ID = 1e12; // far more rows than anyone has, and far inside JavaScript's safe integers
// Times that are in the past by nature: none may be later than now. A post dated 2099 would stay at the top of every page
// that sorts by date, here and on friends' sites, and a comment would use up a friend's allowance for good (limits count
// what's recent). A start, an end or a poll's closing time may be ahead.
const PAST_RE = /^(created|edited|replaced|voted|changed|cancelled|closed|taken)_at$|^last_modified$/;
// The archive's columns that end up in addresses or code paths that trust them: the shapes afterwrd itself makes.
const SHAPES = {
  "media.hash": (v) => HASH_RE.test(v),
  "media.thumb_hash": (v) => HASH_RE.test(v),
  "media.type": (v) => SERVABLE_TYPES.has(v),
  "posts.key": (v) => POST_KEY_RE.test(v),
};

/**
 * A value from an upload, if it suits its column (null if there's none); anything else is `bad()`, which throws.
 * `type`: the column's, as the database declares it. `required`: whether it must have one. `longest`: text in it.
 * @param {{ table: string, name: string, type: string, required: boolean, longest?: number }} column
 * @param {unknown} value @param {() => never} bad
 */
export function checkedValue({ table, name, type, required, longest = MAX_TEXT }, value, bad) {
  // Nothing where the column needs something: said here, not left to the database to fail on (that would be a fault).
  if (value === null || value === undefined) return required ? bad() : null;
  if (type.startsWith("INTEGER")) {
    const n = Number(value);
    if (!Number.isSafeInteger(value)) bad();
    if ((name === "id" || name.endsWith("_id")) && (n < 1 || n > MAX_ID)) bad();
    if (PAST_RE.test(name) && (n < 0 || n > now() + 600)) bad();
  } else if (type.startsWith("REAL")) {
    if (typeof value !== "number" || !Number.isFinite(value)) bad();
  } else if (typeof value !== "string" || value.length > longest) bad();
  const suits = SHAPES[`${table}.${name}`];
  return !suits || suits(value) ? value : bad();
}

// The site's SQLite (as D1 for a group) limits statements to 100 KB of UTF-8; a JavaScript character is at most 3 bytes of it.
const STATEMENT_CHARS = 30_000;

/**
 * Puts checked rows (each its values, in the order of `columns`) into the table `into`. Values go into the SQL as
 * literals: Cloudflare's SQLite allows only 100 bound parameters per statement, far fewer than a batch of rows needs.
 */
export async function insertRows(env, into, columns, rows) {
  const tuples = rows.map((values) => `(${values.map(literal).join(", ")})`);
  await env.DB.batch(insertStatements(into, columns, tuples).map((s) => env.DB.prepare(s)));
}

/** INSERTs of these value tuples ("(1, 'a')"), as few as the statement size allows. */
function insertStatements(into, columns, tuples) {
  const statements = [];
  let batch = [];
  let chars = 0;
  const flush = () => {
    if (batch.length) statements.push(`INSERT INTO ${into} (${columns.join(", ")}) VALUES ${batch.join(", ")}`);
    batch = [];
    chars = 0;
  };
  for (const tuple of tuples) {
    if (chars + tuple.length > STATEMENT_CHARS) flush();
    batch.push(tuple);
    chars += tuple.length;
  }
  flush();
  if (statements.length > 40) throw new Refusal("Too many rows in one request.");
  return statements;
}

/** A value in SQL. */
function literal(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  throw new Error("Unexpected value.");
}
