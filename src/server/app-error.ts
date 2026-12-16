export class AppError extends Error {
  constructor(message: string, public readonly status = 400, public readonly code?: string) {
    super(message);
    this.name = "AppError";
  }
}

function describe(value: unknown) {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value); } catch { return String(value); }
}

export function failureDetail(error: unknown) {
  const messages: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current != null && !seen.has(current) && messages.length < 6) {
    seen.add(current);
    if (current instanceof Error) {
      messages.push(current.message ? `${current.name}: ${current.message}` : current.name);
      current = current.cause;
      continue;
    }
    messages.push(describe(current));
    break;
  }
  const stack = error instanceof Error ? error.stack : undefined;
  return { error: messages.filter(Boolean).join(" ← ") || "未知错误", ...(stack ? { stack } : {}) };
}
