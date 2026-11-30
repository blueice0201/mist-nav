import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { NOTE_ACCESS_HINT_MAX_LENGTH, NOTE_PASSWORD_MAX_LENGTH } from "../lib/notes";
import { AppError, derivePasswordVerifier, reauthenticate, type Session } from "./auth";
import { verifyEqual } from "./crypto";
import { db } from "./db";
import { notes } from "./schema";

export const accessHintInput = z.string().trim().max(NOTE_ACCESS_HINT_MAX_LENGTH, `锁定提示最多 ${NOTE_ACCESS_HINT_MAX_LENGTH} 字`)
  .refine((value) => !["\r", "\n", "\0", "\u2028", "\u2029"].some((character) => value.includes(character)), "锁定提示只能填写一行文字");

const accessPasswordInput = z.string().max(NOTE_PASSWORD_MAX_LENGTH);
export const noteAccessInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("protect"), accessPassword: accessPasswordInput, accessHint: accessHintInput.optional() }),
  z.strictObject({ action: z.literal("change"), accessPassword: accessPasswordInput }),
]);

const unlockFailures = new Map<number, { count: number; until: number }>();
const failureWindow = 5 * 60 * 1000;
// The optional hint follows the existing access record. Old values stay valid,
// and grants match only the password verifier/tag, not the display hint.
const hintSeparator = "\n";
const separatorPosition = sql<number>`instr(${notes.accessPassword}, ${hintSeparator})`;
export const notePasswordRequirement = sql<string | null>`CASE WHEN ${separatorPosition} > 0
  THEN substr(${notes.accessPassword}, 1, ${separatorPosition} - 1) ELSE ${notes.accessPassword} END`;
export const noteAccessHint = sql<string | null>`CASE WHEN ${separatorPosition} > 0
  THEN substr(${notes.accessPassword}, ${separatorPosition} + 1) ELSE NULL END`;

export function noteAccessValue(requirement: string | null, hint: string | null) {
  return requirement && hint ? `${requirement}${hintSeparator}${hint}` : requirement;
}
export const passwordMode = sql<"login" | "custom" | null>`CASE
  WHEN ${notes.accessPassword} IS NULL THEN NULL
  WHEN ${notes.accessPassword} LIKE 'login:%' THEN 'login' ELSE 'custom' END`;

export function readableNotes(userId: number, session?: Session) {
  const grants = session?.userId === userId ? session.unlockedNotes : undefined;
  // Bind all grants as a single parameter, even in accounts with many notes.
  return grants?.size
    ? sql`(${notes.accessPassword} IS NULL OR ${notePasswordRequirement} IN (SELECT value FROM json_each(${JSON.stringify([...grants.values()])})))`
    : sql`${notes.accessPassword} IS NULL`;
}

export function assertNoteReadable(userId: number, id: number, requirement: string | null, session?: Session) {
  if (requirement !== null && (session?.userId !== userId || session.unlockedNotes?.get(id) !== requirement)) {
    throw new AppError("笔记已锁定，请先解锁", 423, "NOTE_LOCKED");
  }
}

export function makeNotePassword(password: string): Promise<string>;
export function makeNotePassword(password: string | null | undefined): Promise<string | null | undefined>;
export async function makeNotePassword(password: string | null | undefined) {
  if (password == null) return password;
  // A fresh salt/tag also invalidates grants in other sessions on any password change.
  const salt = randomBytes(32).toString("hex");
  return password === "" ? `login:${salt}` : `custom:${salt}:${await derivePasswordVerifier(password, salt)}`;
}

function getRequirement(userId: number, id: number) {
  const note = db().select({ value: notePasswordRequirement }).from(notes).where(and(eq(notes.userId, userId), eq(notes.id, id))).get();
  if (!note) throw new AppError("笔记不存在", 404);
  return note.value;
}

export async function unlockNote(session: Session, id: number, password: string, authorize: () => void) {
  const userId = session.userId;
  const requirement = getRequirement(userId, id);
  if (requirement === null) return;
  const [mode, salt, verifier] = requirement.split(":");
  let matches = true;
  if (mode === "login") await reauthenticate(session, password);
  else {
    const now = Date.now();
    for (const [ownerId, failure] of unlockFailures) if (failure.until <= now) unlockFailures.delete(ownerId);
    if ((unlockFailures.get(userId)?.count ?? 0) >= 10) throw new AppError("尝试次数过多，请稍后重试", 429);
    matches = verifyEqual(await derivePasswordVerifier(password, salt), verifier);
  }
  authorize();
  if (getRequirement(userId, id) !== requirement) throw new AppError("笔记密码已更改，请重试", 409);
  if (!matches) {
    const prior = unlockFailures.get(userId);
    const now = Date.now();
    unlockFailures.set(userId, prior && prior.until > now ? { count: prior.count + 1, until: prior.until } : { count: 1, until: now + failureWindow });
    throw new AppError("访问密码不正确", 400, "NOTE_PASSWORD_INVALID");
  }
  (session.unlockedNotes ??= new Map()).set(id, requirement);
}

export function relockNote(session: Session, id: number, hint?: string) {
  const userId = session.userId;
  const accessHint = db().transaction((tx) => {
    const where = and(eq(notes.userId, userId), eq(notes.id, id));
    const note = tx.select({ requirement: notePasswordRequirement, hint: noteAccessHint }).from(notes).where(where).get();
    if (!note) throw new AppError("笔记不存在", 404);
    if (note.requirement === null) throw new AppError("笔记未设置访问密码", 409);
    assertNoteReadable(userId, id, note.requirement, session);
    const nextHint = hint === undefined ? note.hint : hint || null;
    if (nextHint !== note.hint) {
      // A display-hint edit does not change the password or content revision.
      tx.update(notes).set({ accessPassword: noteAccessValue(note.requirement, nextHint) }).where(where).run();
    }
    return nextHint;
  }, { behavior: "immediate" });
  session.unlockedNotes?.delete(id);
  return { ok: true, accessHint };
}

export async function updateNoteAccess(session: Session, id: number, input: z.infer<typeof noteAccessInput>, authorize: () => void) {
  const userId = session.userId;
  const previous = getRequirement(userId, id);
  const protecting = input.action === "protect";
  if (protecting && previous !== null) throw new AppError("笔记已设置访问密码，请解锁后改密", 409);
  if (!protecting && previous === null) throw new AppError("笔记未设置访问密码，请先加密", 409);
  assertNoteReadable(userId, id, previous, session);
  const requirement = await makeNotePassword(input.accessPassword);
  authorize();
  const accessHint = db().transaction((tx) => {
    const where = and(eq(notes.userId, userId), eq(notes.id, id));
    const note = tx.select({ requirement: notePasswordRequirement, hint: noteAccessHint }).from(notes).where(where).get();
    if (!note) throw new AppError("笔记不存在", 404);
    if (note.requirement !== previous) throw new AppError("笔记密码已更改，请重试", 409);
    assertNoteReadable(userId, id, note.requirement, session);
    const hint = input.action === "protect" ? input.accessHint || null : note.hint;
    tx.update(notes).set({ accessPassword: noteAccessValue(requirement, hint) }).where(where).run();
    return hint;
  }, { behavior: "immediate" });
  // A fresh verifier/tag also makes grants from other sessions invalid.
  session.unlockedNotes?.delete(id);
  return { passwordMode: input.accessPassword === "" ? "login" as const : "custom" as const, accessHint };
}
