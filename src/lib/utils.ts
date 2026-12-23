import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
export function cn(...inputs: ClassValue[]) { return twMerge(clsx(inputs)); }

export function domainOf(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}

export const SESSION_LOCK_SIGNAL = "mist:session-locked";

export function randomId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export class ApiError extends Error { constructor(message: string, public code?: string) { super(message); } }
export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...options?.headers },
    cache: "no-store",
  });
  const data = await response.json();
  if (response.status === 401 && !path.startsWith("auth/") && typeof window !== "undefined") window.dispatchEvent(new Event("mist:locked"));
  if (!response.ok) throw new ApiError(data.error || "操作未完成，请重试", data.code);
  if (path === "auth/lock" && typeof window !== "undefined") {
    // Tabs share the cookie but not rendered notes; clear them even if the user signs back in immediately.
    try { localStorage.setItem(SESSION_LOCK_SIGNAL, `${Date.now()}:${Math.random()}`); } catch { /* storage can be disabled */ }
  }
  return data as T;
}
