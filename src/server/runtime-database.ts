import { isCloudflareTarget } from "./runtime";
import { cloudflareEnv } from "./cloudflare/context";
import { D1DatabaseAdapter } from "./db/d1";
import type { DatabaseAdapter } from "./db/types";

export async function getRuntimeDatabase(): Promise<DatabaseAdapter> {
  if (isCloudflareTarget() || process.env.MIST_DEPLOY_TARGET === "cloudflare") {
    const env = await cloudflareEnv();
    if (!env.DB) throw new Error("缺少 Cloudflare binding: DB");
    return new D1DatabaseAdapter(env.DB as never);
  }
  // Keep this as a regular dynamic import so Next's standalone tracer emits
  // the provider chunk. The Cloudflare build replaces the target branch and
  // does not load this Node-only adapter at runtime.
  return (await import("./db/provider")).getDatabase();
}