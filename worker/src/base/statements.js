// How a migration file (migrations/*.sql) is split into statements, here and in the tools that build the schema on
// this computer (scripts/schema.mjs): its comments taken out (they can hold semicolons), then at each semicolon, except
// those inside a trigger's BEGIN … END, which belong to the trigger. Migrations hold plain DDL and the odd INSERT, with
// no semicolons inside strings.

/** @param {string} sql @returns {string[]} */
export function statements(sql) {
  const out = [];
  let open = "";
  for (const piece of sql.split("\n").map((line) => line.replace(/--.*$/, "")).join("\n").split(";")) {
    open = open ? `${open};${piece}` : piece;
    const text = open.trim();
    if (/^CREATE\s+TRIGGER\b/i.test(text) && !/\bEND$/i.test(text)) continue; // inside the trigger's body
    if (text) out.push(text);
    open = "";
  }
  if (open.trim()) out.push(open.trim());
  return out;
}
