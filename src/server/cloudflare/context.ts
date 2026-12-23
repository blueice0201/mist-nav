import { getCloudflareContext } from "@opennextjs/cloudflare";
import { CloudflareKeyProvider } from "../keys/cloudflare";
import { KVObjectStorage, type KVNamespaceLike } from "../storage/kv";

export type CloudflareRequestEnv = Record<string, unknown> & { DB?: unknown; ATTACHMENTS_KV?: KVNamespaceLike; PASSWORD_RESET_KEY?: string | Uint8Array; SESSION_WRAP_KEY?: string | Uint8Array; MAIL_SETTINGS_KEY?: string | Uint8Array };
export async function cloudflareEnv() { return (await getCloudflareContext({ async: true })).env as CloudflareRequestEnv; }
export async function cloudflareKeyProvider() { return new CloudflareKeyProvider(await cloudflareEnv()); }
export async function cloudflareStorage() { const env = await cloudflareEnv(); if (!env.ATTACHMENTS_KV) throw new Error("缺少 Cloudflare binding: ATTACHMENTS_KV"); return new KVObjectStorage(env.ATTACHMENTS_KV); }
