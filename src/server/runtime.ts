export type DeployTarget = "node" | "cloudflare";

function env(name: string): string | undefined {
  return typeof process !== "undefined" ? process.env[name] : undefined;
}

export function deployTarget(): DeployTarget {
  const value = env("DEPLOY_TARGET")?.trim().toLowerCase();
  return value === "cloudflare" || value === "workers" ? "cloudflare" : "node";
}

export function isCloudflareTarget() {
  return deployTarget() === "cloudflare";
}

export function configuredValue(name: string) {
  return env(name)?.trim() || undefined;
}

export function requiredBinding<T>(bindings: Record<string, unknown> | undefined, name: string): T {
  const value = bindings?.[name];
  if (value === undefined || value === null) throw new Error(`缺少 Cloudflare binding: ${name}`);
  return value as T;
}
