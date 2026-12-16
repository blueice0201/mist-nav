import { AppError } from "./auth";
import { cloudflareDatabase } from "./db";
import { deriveKeysUniversal } from "../crypto-universal";
import { makeNotePassword } from "./notes";

const failures = new Map<string, { count: number; until: number }>();
const failureWindow = 5 * 60 * 1000;

export async function storedSiteAccessPassword(value: string | null | undefined) {
  if (value == null) return value;
  if (!value) throw new AppError("请设置访问密码");
  return makeNotePassword(value);
}

async function assertSiteAccessPassword(stored: string | null, password: string, bucket: string) {
  if (!stored) return;
  const now = Date.now();
  for (const [key, failure] of failures) if (failure.until <= now) failures.delete(key);
  if ((failures.get(bucket)?.count ?? 0) >= 10) throw new AppError("尝试次数过多，请稍后重试", 429);
  const [mode, salt, verifier] = stored.split("\n")[0]?.split(":") ?? [];
  let matches = false;
  if (mode === "custom" && salt && verifier) {
    const derived = await deriveKeysUniversal(password, salt);
    matches = derived.verifier === verifier;
    derived.key.fill(0);
  }
  if (!matches) {
    const prior = failures.get(bucket);
    failures.set(bucket, prior && prior.until > now ? { count: prior.count + 1, until: prior.until } : { count: 1, until: now + failureWindow });
    throw new AppError("访问密码不正确", 400, "SITE_PASSWORD_INVALID");
  }
  failures.delete(bucket);
}

export async function unlockPublicSite(id: number, password: string) {
  const row = await (await cloudflareDatabase()).first<Record<string, unknown>>("SELECT access_password, is_public, archived_at FROM sites WHERE id = ?", [id]);
  if (!row || !row.is_public || row.archived_at != null) throw new AppError("站点不存在", 404);
  await assertSiteAccessPassword(row.access_password == null ? null : String(row.access_password), password, `public:${id}`);
  return { ok: true as const };
}

export async function unlockOwnSite(id: number, userId: number, password: string) {
  const row = await (await cloudflareDatabase()).first<Record<string, unknown>>("SELECT access_password FROM sites WHERE id = ? AND user_id = ?", [id, userId]);
  if (!row) throw new AppError("站点不存在", 404);
  await assertSiteAccessPassword(row.access_password == null ? null : String(row.access_password), password, `user:${userId}`);
  return { ok: true as const };
}
