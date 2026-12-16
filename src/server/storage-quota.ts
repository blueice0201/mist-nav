import { eq } from "drizzle-orm";
import { STORAGE_MB_BYTES } from "../lib/storage-quota";
import { AppError } from "./auth";
import { db } from "./db";
import { users } from "./schema";

// Call within the same write transaction as the storage change.
export function assertStorageGrowth(userId: number, growthBytes: number) {
  if (growthBytes <= 0) return;
  const storage = db().select({ quotaMb: users.storageQuotaMb, usedBytes: users.storageUsedBytes })
    .from(users).where(eq(users.id, userId)).get();
  if (!storage) throw new AppError("用户不存在", 404);
  if (storage.usedBytes + growthBytes > storage.quotaMb * STORAGE_MB_BYTES) {
    throw new AppError(`此操作将超出个人空间容量（${storage.quotaMb} MB），请删除不需要的内容后重试。`, 413, "STORAGE_QUOTA_EXCEEDED");
  }
}
