import { and, eq } from "drizzle-orm";
import { db } from "./db";
import { attachments } from "./schema";
import { AppError } from "./auth";

export function getMemoAttachment(userId: number, id: number) {
  const row = db().select().from(attachments).where(and(eq(attachments.userId, userId), eq(attachments.scope, "memo"), eq(attachments.id, id))).get();
  if (!row) throw new AppError("附件不存在", 404);
  return row;
}
