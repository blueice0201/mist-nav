export type CategoryAnchor = number | "uncategorized";

export type WorkspaceModule = "sites" | "certificates" | "notes";
export type ScrollDirection = -1 | 1;
export type WorkspaceSelection = CategoryAnchor | Exclude<WorkspaceModule, "sites">;

export function restoreWorkspaceSelection(
  value: string | null, categories: readonly { id: number }[], access: { certificates: boolean; notes: boolean },
): WorkspaceSelection | null {
  if (value === "certificates" || value === "notes") return access[value] ? value : null;
  if (value === "uncategorized") return value;
  if (!value || !/^[1-9][0-9]*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && categories.some((category) => category.id === id) ? id : null;
}

export function workspaceNeighbors(current: WorkspaceModule, access: { certificates: boolean; notes: boolean }) {
  const modules: WorkspaceModule[] = ["sites"];
  if (access.certificates) modules.push("certificates");
  if (access.notes) modules.push("notes");
  const index = modules.indexOf(current);
  return {
    previous: index > 0 ? modules[index - 1] : null,
    next: index >= 0 ? modules[index + 1] ?? null : null,
  };
}

const EDGE_TOLERANCE = 1;
const WHEEL_GESTURE_GAP = 200;

export function atScrollEdge(distance: number) {
  return distance <= EDGE_TOLERANCE;
}

export function categoryAtScroll(top: number, max: number, anchors: { category: CategoryAnchor; offset: number }[]) {
  let current = anchors[0]?.category ?? null;
  if (atScrollEdge(top)) return current;
  if (atScrollEdge(max - top)) return anchors.at(-1)?.category ?? current;
  for (const { category, offset } of anchors) {
    if (offset > top + 24) break;
    current = category;
  }
  return current;
}

export type ScrollBoundary = { armed: boolean; lastInput: number };
export const idleScrollBoundary: ScrollBoundary = { armed: false, lastInput: -Infinity };

export function pushScrollBoundary(previous: ScrollBoundary, input: {
  time: number; towardEdge: boolean; atEdge: boolean; reachingEdge: boolean; freshGesture?: boolean;
}) {
  const fresh = input.freshGesture ?? input.time - previous.lastInput >= WHEEL_GESTURE_GAP;
  const advance = input.towardEdge && input.atEdge && previous.armed && fresh;
  return {
    advance,
    boundary: { armed: !advance && input.towardEdge && (input.atEdge || input.reachingEdge), lastInput: input.time },
  };
}
