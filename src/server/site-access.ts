import { and, eq } from "drizzle-orm";
import { AppError, derivePasswordVerifier } from "./auth";
import { verifyEqual } from "./crypto";
import { db } from "./db";
import { makeNotePassword } from "./note-access";
import { sites } from "./schema";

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
  const matches = mode === "custom" && !!salt && !!verifier && verifyEqual(await derivePasswordVerifier(password, salt), verifier);
  if (!matches) {
    const prior = failures.get(bucket);
    failures.set(bucket, prior && prior.until > now ? { count: prior.count + 1, until: prior.until } : { count: 1, until: now + failureWindow });
    throw new AppError("访问密码不正确", 400, "SITE_PASSWORD_INVALID");
  }
  failures.delete(bucket);
}

export async function unlockPublicSite(id: number, password: string) {
  const site = db().select({ accessPassword: sites.accessPassword, isPublic: sites.isPublic, archivedAt: sites.archivedAt }).from(sites).where(eq(sites.id, id)).get();
  if (!site || !site.isPublic || site.archivedAt !== null) throw new AppError("站点不存在", 404);
  await assertSiteAccessPassword(site.accessPassword, password, `public:${id}`);
  return { ok: true as const };
}

export async function unlockOwnSite(id: number, userId: number, password: string) {
  const site = db().select({ accessPassword: sites.accessPassword }).from(sites).where(and(eq(sites.id, id), eq(sites.userId, userId))).get();
  if (!site) throw new AppError("站点不存在", 404);
  await assertSiteAccessPassword(site.accessPassword, password, `user:${userId}`);
  return { ok: true as const };
}
