// The server's tools (tools.js) reach a self-hosted site's database through the object that holds it, the site's
// Outbox named "site" (src/base/objects.js), with this small client: it sends statements to the object's query() and gives
// back what the site's own code expects (src/base/sqlite.js gives the site the same interface). It covers only what the
// tools use: prepare().bind(), first(), all(), run(), raw() and batch() (one transaction), with D1's result shapes.

/** D1 gives blobs back as arrays of byte values; Durable Objects give ArrayBuffers. */
function fromSqlite(row) {
  for (const [key, value] of Object.entries(row)) if (value instanceof ArrayBuffer) row[key] = [...new Uint8Array(value)];
  return row;
}

/** A value as D1 would bind it: booleans as 1 and 0; undefined, objects and the like refused, as D1 refuses them. */
function toSqlite(value) {
  if (value === null || typeof value === "number" || typeof value === "string" || typeof value === "bigint") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  if (Array.isArray(value) && value.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) return new Uint8Array(value).buffer;
  throw new TypeError(`D1_TYPE_ERROR: Type '${typeof value}' not supported for value '${value}'`);
}

class Statement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values) {
    return new Statement(this.db, this.sql, values.map(toSqlite));
  }

  plain() {
    return { sql: this.sql, params: this.params };
  }

  async all() {
    const [{ columns, ...result }] = await this.db.send([this.plain()], false);
    return result;
  }

  run() {
    return this.all();
  }

  async first(column) {
    const [row] = (await this.all()).results;
    if (!row) return null;
    if (column === undefined) return row;
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: Column not found (${column})`);
    return row[column];
  }

  async raw({ columnNames = false } = {}) {
    const [{ columns, results }] = await this.db.send([this.plain()], false);
    const rows = results.map((row) => columns.map((name) => row[name]));
    return columnNames ? [columns, ...rows] : rows;
  }
}

/**
 * The database of the site whose objects are `namespace`. The object is looked up for each call: a stub made while
 * answering one request can't be used while answering another. Every call carries the site's key first
 * (objects.js checkKey).
 * @param {any} namespace @param {string} key
 */
export function siteDatabase(namespace, key) {
  const db = {
    send: (statements, together) => namespace.get(namespace.idFromName("site")).query(key, statements, together),
    prepare: (sql) => new Statement(db, sql),
    async batch(statements) {
      if (!statements.length) return [];
      return (await db.send(statements.map((s) => s.plain()), true)).map(({ columns, ...result }) => result);
    },
    exec() {
      throw new Error("exec() isn't available on a self-hosted site's database.");
    },
  };
  return db;
}
