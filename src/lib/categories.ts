import type { Category, CategoryPosition } from "./types";

export const MAX_CATEGORY_LEVELS = 3;

export function compareWeigh(a: { weigh: number; id: number }, b: { weigh: number; id: number }) {
  return b.weigh - a.weigh || a.id - b.id;
}

export function descendantIds(categories: Category[], id: number) {
  const result = new Set([id]);
  const children = new Map<number, number[]>();
  for (const category of categories) if (category.parentId !== null) {
    const siblings = children.get(category.parentId) || [];
    siblings.push(category.id); children.set(category.parentId, siblings);
  }
  const pending = [id];
  while (pending.length) for (const child of children.get(pending.pop()!) || []) {
    if (!result.has(child)) { result.add(child); pending.push(child); }
  }
  return result;
}

export function flattenCategories(categories: Category[]) {
  const groups = new Map<number | null, Category[]>();
  for (const category of [...categories].sort(compareWeigh)) {
    const siblings = groups.get(category.parentId) || [];
    siblings.push(category); groups.set(category.parentId, siblings);
  }
  const result: { category: Category; depth: number; path: string }[] = [];
  const visited = new Set<number>();
  function visit(category: Category, depth: number, parents: string[]) {
    if (visited.has(category.id)) return;
    visited.add(category.id);
    const names = [...parents, category.name];
    result.push({ category, depth, path: names.join(" / ") });
    for (const child of groups.get(category.id) || []) visit(child, depth + 1, names);
  }
  for (const category of groups.get(null) || []) visit(category, 0, []);
  // Keep every category reachable while a list is being refreshed.
  for (const category of categories) if (!visited.has(category.id)) visit(category, 0, []);
  return result;
}

export type CategoryDrop = { id: number | null; position: "before" | "inside" | "after" };

export function canReparentCategory(categories: CategoryPosition[], id: number | undefined, parentId: number | null) {
  const parents = new Map(categories.map((category) => [category.id, category.parentId]));
  if (id !== undefined && !parents.has(id)) return false;
  const ancestors = new Set(id === undefined ? [] : [id]);
  let parentLevels = 0;
  while (parentId !== null) {
    if (ancestors.has(parentId) || !parents.has(parentId)) return false;
    ancestors.add(parentId); parentLevels++;
    parentId = parents.get(parentId)!;
  }
  let subtreeLevels = 1;
  if (id !== undefined) {
    const children = new Map<number, number[]>();
    for (const category of categories) if (category.parentId !== null) {
      const siblings = children.get(category.parentId) || [];
      siblings.push(category.id); children.set(category.parentId, siblings);
    }
    const visited = new Set<number>();
    const pending = [{ id, level: 1 }];
    while (pending.length) {
      const current = pending.pop()!;
      if (visited.has(current.id)) return false;
      visited.add(current.id);
      subtreeLevels = Math.max(subtreeLevels, current.level);
      for (const child of children.get(current.id) || []) pending.push({ id: child, level: current.level + 1 });
    }
  }
  return parentLevels + subtreeLevels <= MAX_CATEGORY_LEVELS;
}

export function moveCategory(categories: Category[], id: number, drop: CategoryDrop): Category[] {
  const source = categories.find((category) => category.id === id);
  const target = categories.find((category) => category.id === drop.id);
  if (!source || (drop.id !== null && (!target || descendantIds(categories, id).has(drop.id)))) return categories;
  const parentId = target ? drop.position === "inside" ? target.id : target.parentId : null;
  if (!canReparentCategory(categories, id, parentId)) return categories;
  const siblings = categories.filter((category) => category.id !== id && category.parentId === parentId).sort(compareWeigh);
  const index = target && drop.position !== "inside" ? siblings.findIndex((category) => category.id === target.id) + (drop.position === "after" ? 1 : 0) : siblings.length;
  siblings.splice(index, 0, { ...source, parentId });
  const positions = new Map(siblings.map((category, index) => [category.id, { ...category, weigh: (siblings.length - index) * 10 }]));
  return categories.map((category) => positions.get(category.id) || category);
}

export function categoryPositions(categories: Category[]): CategoryPosition[] {
  return categories.map(({ id, parentId, weigh }) => ({ id, parentId, weigh }));
}
