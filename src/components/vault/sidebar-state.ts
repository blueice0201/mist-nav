"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { WorkspaceSelection } from "@/lib/workspace-scroll";

const workspaceSelectionKey = (userId: number) => `mist-workspace-selection:${userId}`;

export function readWorkspaceSelection(userId: number) {
  try { return sessionStorage.getItem(workspaceSelectionKey(userId)); }
  catch { return null; }
}

export function rememberWorkspaceSelection(userId: number, selection: WorkspaceSelection | null) {
  const key = workspaceSelectionKey(userId);
  const value = selection === null ? null : String(selection);
  try {
    if (sessionStorage.getItem(key) === value) return;
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch { /* Navigation still works when browser storage is unavailable. */ }
}

const sidebarEvent = "mist:sidebar-state";
const fallbackValues = new Map<string, string>();

function subscribe(onChange: () => void) {
  function syncStorage(event: StorageEvent) {
    if (event.key === null) fallbackValues.clear();
    else fallbackValues.delete(event.key);
    onChange();
  }
  window.addEventListener(sidebarEvent, onChange);
  window.addEventListener("storage", syncStorage);
  return () => {
    window.removeEventListener(sidebarEvent, onChange);
    window.removeEventListener("storage", syncStorage);
  };
}

function readPreference(key: string | null, defaultValue: string) {
  if (key === null) return defaultValue;
  const fallback = fallbackValues.get(key);
  if (fallback !== undefined) return fallback;
  try { return localStorage.getItem(key) ?? defaultValue; }
  catch { return defaultValue; }
}

function savePreference(key: string, value: string) {
  try { localStorage.setItem(key, value); fallbackValues.delete(key); }
  catch { fallbackValues.set(key, value); }
  window.dispatchEvent(new Event(sidebarEvent));
}

function usePreference(key: string | null, defaultValue: string) {
  const snapshot = useCallback(() => readPreference(key, defaultValue), [key, defaultValue]);
  const serverSnapshot = useCallback(() => defaultValue, [defaultValue]);
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}

function parseCategories(value: string): Set<number> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return new Set(parsed.filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0));
  } catch { /* Invalid cached preferences use the default expanded state. */ }
  return new Set();
}

export function useSidebarState(userId?: number) {
  const sidebarKey = "mist-sidebar-collapsed";
  const categoryKey = userId === undefined ? null : `mist-collapsed-categories:${userId}`;
  const sidebarValue = usePreference(sidebarKey, "false");
  const categoryValue = usePreference(categoryKey, "[]");
  const collapsedCategories = useMemo(() => parseCategories(categoryValue), [categoryValue]);

  function toggleSidebar() {
    savePreference(sidebarKey, String(readPreference(sidebarKey, "false") !== "true"));
  }

  function toggleCategory(id: number) {
    if (categoryKey === null) return;
    const next = parseCategories(readPreference(categoryKey, "[]"));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    savePreference(categoryKey, JSON.stringify([...next]));
  }

  return { sidebarCollapsed: sidebarValue === "true", collapsedCategories, toggleSidebar, toggleCategory };
}
