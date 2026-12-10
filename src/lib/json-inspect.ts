import { parseTree, type Node } from "jsonc-parser";
import { transformJson, validateJson } from "./json-tool";

export type JsonDocument = { text: string; root: Node };
type JsonKey = string | number;

export function inspectJson(text: string, label?: string): JsonDocument {
  validateJson(text, label);
  return { text, root: parseTree(text)! };
}

export function jsonNodeText(document: JsonDocument, node: Node) {
  return document.text.slice(node.offset, node.offset + node.length);
}

function properties(node: Node) {
  // After validation each property has a key and a value node.
  return (node.children ?? []).map(property => property.children as [Node, Node]);
}

export function jsonChildren(node: Node): [JsonKey, Node][] {
  if (node.type === "object") return properties(node).map(([key, value]) => [key.value as string, value]);
  if (node.type === "array") return (node.children ?? []).map((value, index) => [index, value]);
  return [];
}

const identifier = /^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u;

function nextPath(path: string, key: JsonKey) {
  if (typeof key === "number") return path + "[" + key + "]";
  return path + (identifier.test(key) ? "." + key : "[" + JSON.stringify(key) + "]");
}

export function sortJsonFields(text: string) {
  const document = inspectJson(text);
  function sorted(node: Node): string {
    if (node.type === "array") return "[" + (node.children ?? []).map(sorted).join(",") + "]";
    if (node.type !== "object") return jsonNodeText(document, node);
    const fields = properties(node).sort(([a], [b]) => a.value < b.value ? -1 : a.value > b.value ? 1 : 0);
    return "{" + fields.map(([key, value]) => jsonNodeText(document, key) + ":" + sorted(value)).join(",") + "}";
  }
  return transformJson(sorted(document.root), "format");
}

type JsonMatch = { path: string; value: string };
type NodeAtPath = { path: string; node: Node };

function findByPath(root: NodeAtPath, query: string) {
  // A single step is .name, ["name"], [index], .* or [*].
  const step = /\.([$_\p{ID_Start}][$\p{ID_Continue}]*|\*)|\[(?:(0|[1-9]\d*)|(\*)|("(?:[^"\\]|\\.)*"))\]/uy;
  let matches = [root];
  let index = 1;
  while (index < query.length) {
    step.lastIndex = index;
    const part = step.exec(query);
    if (!part) throw new Error('路径格式有误，可使用 $.items[0].id、$.items[*].id 或 $["字段名"]');
    const [, name, arrayIndex, wildcard, quotedName] = part;
    const key = wildcard || name === "*" ? null
      : quotedName ? JSON.parse(quotedName) as string : name ?? Number(arrayIndex);
    matches = matches.flatMap(parent => jsonChildren(parent.node)
      .filter(([childKey]) => key === null || childKey === key)
      .map(([childKey, node]) => ({ node, path: nextPath(parent.path, childKey) })));
    index = step.lastIndex;
  }
  return matches;
}

export function searchJsonFields(text: string, search: string): JsonMatch[] {
  const query = search.trim();
  if (!query) throw new Error("请输入字段名或路径");
  const document = inspectJson(text);
  const root: NodeAtPath = { node: document.root, path: "$" };
  if (query === "$" || query.startsWith("$.") || query.startsWith("$[")) {
    return findByPath(root, query).map(({ node, path }) => ({ path, value: jsonNodeText(document, node) }));
  }

  const matches: JsonMatch[] = [];
  const needle = query.toLowerCase();
  function walk(node: Node, path: string) {
    for (const [key, child] of jsonChildren(node)) {
      const childPath = nextPath(path, key);
      if (typeof key === "string" && key.toLowerCase().includes(needle)) {
        matches.push({ path: childPath, value: jsonNodeText(document, child) });
      }
      walk(child, childPath);
    }
  }
  walk(root.node, root.path);
  return matches;
}

export type JsonChange = { kind: "added" | "removed" | "changed"; path: string; before?: string; after?: string };

function decimalKey(text: string) {
  const [mantissa, exponent = "0"] = text.toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = (whole + fraction).replace(/^-?0*/, "");
  if (!digits) return "0";
  const significant = digits.replace(/0+$/, "");
  const power = BigInt(exponent) + BigInt(digits.length - significant.length - fraction.length);
  return (whole.startsWith("-") ? "-" : "") + significant + "e" + power;
}

function groupFields(node: Node) {
  const grouped = new Map<string, Node[]>();
  for (const [key, value] of properties(node)) {
    const name = key.value as string;
    const existing = grouped.get(name);
    if (existing) existing.push(value);
    else grouped.set(name, [value]);
  }
  return grouped;
}

export function compareJson(before: string, after: string): JsonChange[] {
  const left = inspectJson(before, "原始 JSON ");
  const right = inspectJson(after, "修改后 JSON ");
  const changes: JsonChange[] = [];

  function compare(a: Node | undefined, b: Node | undefined, path: string) {
    if (a?.type === "object" && b?.type === "object") {
      const beforeFields = groupFields(a);
      const afterFields = groupFields(b);
      for (const key of new Set([...beforeFields.keys(), ...afterFields.keys()])) {
        const prior = beforeFields.get(key) ?? [];
        const next = afterFields.get(key) ?? [];
        const childPath = nextPath(path, key);
        for (let i = 0; i < Math.max(prior.length, next.length); i++) compare(prior[i], next[i], childPath);
      }
      return;
    }
    if (a?.type === "array" && b?.type === "array") {
      const prior = a.children ?? [];
      const next = b.children ?? [];
      for (let i = 0; i < Math.max(prior.length, next.length); i++) compare(prior[i], next[i], nextPath(path, i));
      return;
    }

    const previous = a && jsonNodeText(left, a);
    const current = b && jsonNodeText(right, b);
    if (previous === current) return;
    if (a?.type === "string" && b?.type === "string" && a.value === b.value) return;
    if (a?.type === "number" && b?.type === "number" && decimalKey(previous!) === decimalKey(current!)) return;
    changes.push({ kind: !a ? "added" : !b ? "removed" : "changed", path, before: previous, after: current });
  }

  compare(left.root, right.root, "$");
  return changes;
}
