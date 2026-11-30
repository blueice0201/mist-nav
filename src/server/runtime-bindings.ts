import { isCloudflareTarget } from "./runtime";
import { configureDatabaseBindings, type DatabaseBindings } from "./db/provider";
import { configureStorageBindings, type StorageBindings } from "./storage/provider";
import { configureKeyBindings, type CloudflareKeyBindings } from "./keys/provider";

export type RequestBindings = DatabaseBindings & StorageBindings & CloudflareKeyBindings & Record<string, unknown>;

export async function getRequestBindings(): Promise<RequestBindings | undefined> {
  if (!isCloudflareTarget() && process.env.MIST_DEPLOY_TARGET !== "cloudflare") return undefined;
  const { getCloudflareContext } = await import("@opennextjs/cloudflare");
  const { env } = await getCloudflareContext({ async: true });
  return env as RequestBindings;
}

export function configureRequestBindings(bindings: RequestBindings | undefined) {
  if (!bindings) return;
  configureDatabaseBindings(bindings);
  configureStorageBindings(bindings);
  configureKeyBindings(bindings);
}

