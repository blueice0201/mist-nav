export type SchemaColumn = { name: string; definition: string; type: string; primary: boolean };
export type LiveColumn = { name: string; type: string; pk: number };

const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
const tableConstraint = /^(PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CONSTRAINT|CHECK)\b/i;

function readBalanced(sql: string, openIndex: number) {
  let depth = 0;
  let quote = "";
  for (let index = openIndex; index < sql.length; index += 1) {
    const character = sql[index];
    if (quote) {
      if (character === quote) {
        if (sql[index + 1] === quote) { index += 1; continue; }
        quote = "";
      }
      continue;
    }
    if (character === "'" || character === '"') { quote = character; continue; }
    if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth === 0) return sql.slice(openIndex + 1, index);
    }
  }
  throw new Error("建表语句括号不匹配");
}

function splitComma(body: string) {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index];
    if (quote) {
      if (character === quote) {
        if (body[index + 1] === quote) { index += 1; continue; }
        quote = "";
      }
      continue;
    }
    if (character === "'" || character === '"') { quote = character; continue; }
    if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    else if (character === "," && depth === 0) {
      parts.push(body.slice(start, index).trim());
      start = index + 1;
    }
  }
  const last = body.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

export function tablesFromSchemaSql(sql: string) {
  const tables = new Map<string, SchemaColumn[]>();
  const pattern = /CREATE TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gi;
  for (const match of sql.matchAll(pattern)) {
    const name = match[1];
    const body = readBalanced(sql, match.index + match[0].length - 1);
    const columns: SchemaColumn[] = [];
    for (const part of splitComma(body)) {
      if (tableConstraint.test(part)) continue;
      const parsed = part.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z]+)([\s\S]*)$/);
      if (!parsed) continue;
      columns.push({
        name: parsed[1],
        type: parsed[2].toUpperCase(),
        primary: /\bPRIMARY\s+KEY\b/i.test(part),
        definition: part.trim(),
      });
    }
    tables.set(name, columns);
  }
  return tables;
}

function canAdd(column: SchemaColumn) {
  if (column.primary || /\bPRIMARY\s+KEY\b|\bUNIQUE\b/i.test(column.definition)) return false;
  if (/\bNOT\s+NULL\b/i.test(column.definition) && !/\bDEFAULT\b/i.test(column.definition)) return false;
  return identifier.test(column.name);
}

// Adds columns the current schema expects and this table does not have yet.
// A table with an unknown column or a different type is left untouched and reported in `blocked`.
export function columnSyncPlan(expected: Map<string, SchemaColumn[]>, actual: Map<string, LiveColumn[]>) {
  const statements: string[] = [];
  const blocked: string[] = [];
  for (const [table, columns] of expected) {
    if (!identifier.test(table)) continue;
    const live = actual.get(table);
    if (!live?.length) continue;
    const expectedByName = new Map(columns.map((column) => [column.name, column]));
    const compatible = live.every((column) => {
      const want = expectedByName.get(column.name);
      return Boolean(want) && want!.type === String(column.type).toUpperCase();
    });
    if (!compatible) { blocked.push(table); continue; }
    const present = new Set(live.map((column) => column.name));
    let tableBlocked = false;
    for (const column of columns) {
      if (present.has(column.name)) continue;
      if (!canAdd(column)) { tableBlocked = true; continue; }
      statements.push(`ALTER TABLE ${table} ADD COLUMN ${column.definition}`);
    }
    if (tableBlocked) blocked.push(table);
  }
  return { statements, blocked };
}

export function planAdditiveColumns(expected: Map<string, SchemaColumn[]>, actual: Map<string, LiveColumn[]>) {
  return columnSyncPlan(expected, actual).statements;
}
