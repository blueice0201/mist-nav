import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

test("email changes require a bounded, expiring, single-use code only when SMTP is available", async (t) => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-email-code-")), "vault.db");
  const { db } = await import("../src/server/db");
  const { users, emailVerifications } = await import("../src/server/schema");
  const auth = await import("../src/server/auth");
  const mail = await import("../src/server/mail-settings");
  const profile = { spaceName: "Email space", spaceIcon: "mist", spaceDescription: "" };
  const password = "email-code-password-2026";
  const token = await auth.register({ ...profile, username: "owner", email: "old@example.com", password }, true);
  let otherToken: string | undefined;
  let clock = Date.now(); t.mock.method(Date, "now", () => clock);
  const messages: { to: string; text: string }[] = [];
  const sender = t.mock.method(mail, "sendNotification", async (to: string, _subject: string, text: string) => { messages.push({ to, text }); });
  const code = () => messages.at(-1)!.text.match(/验证码：(\d{6})/)![1];
  const rejectsCode = (fn: () => unknown, expression: RegExp) => assert.throws(fn, (error: unknown) => error instanceof auth.AppError && expression.test(error.message));
  const smtp = { enabled: true, host: "smtp.example.com", port: 465, security: "tls" as const, username: "", from: "sender@example.com" };
  try {
    const session = auth.sessionFor(token)!; const id = session.userId;
    assert.equal(auth.accountEmailVerificationStatus(id).emailVerificationEnabled, false);
    assert.equal(auth.updateAccountInfo(id, { username: "owner", email: "plain@example.com", emailCode: "not-a-code" }).email, "plain@example.com");
    await assert.rejects(auth.sendAccountEmailCode(session, "new@example.com"), (error: unknown) => error instanceof auth.AppError && error.code === "EMAIL_VERIFICATION_UNAVAILABLE");
    assert.equal(messages.length, 0);
    mail.saveMailSettings(smtp);
    assert.equal(auth.accountEmailVerificationStatus(id).emailVerificationEnabled, true);
    assert.equal(auth.updateAccountInfo(id, { username: "renamed", email: "plain@example.com" }).username, "renamed");
    rejectsCode(() => auth.updateAccountInfo(id, { username: "lost_name", email: "new@example.com" }), /请输入邮箱验证码/);
    assert.equal(auth.getUser(id)!.username, "renamed");
    rejectsCode(() => auth.updateProfile(id, { ...profile, email: "bypass@example.com" }), /请输入邮箱验证码/);
    const result = await auth.sendAccountEmailCode(session, "new@example.com");
    assert.equal(result.retryAfter, 60); assert.equal(result.expiresIn, 600);
    assert.equal(messages.at(-1)!.to, "new@example.com");
    const persisted = db().select().from(emailVerifications).where(eq(emailVerifications.id, `user:${id}`)).get();
    assert.equal(persisted?.email, "new@example.com");
    assert.equal(persisted?.previousEmail, "plain@example.com");
    assert.ok(persisted?.codeHash);
    assert.equal(auth.accountEmailVerificationStatus(id).retryAfter, 60);
    await assert.rejects(auth.sendAccountEmailCode(session, "different@example.com"), (error: unknown) => error instanceof auth.AppError && error.status === 429);
    rejectsCode(() => auth.updateAccountInfo(id, { username: "renamed", email: "different@example.com", emailCode: code() }), /先为当前邮箱获取/);
    const otherId = db().insert(users).values({ ...auth.getUser(id)!, id: undefined, username: "other", authRef: randomUUID() }).returning({ id: users.id }).get()!.id;
    rejectsCode(() => auth.updateAccountInfo(otherId, { username: "other", email: "new@example.com", emailCode: code() }), /先为当前邮箱获取/);
    const wrong = code() === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 5; attempt++) rejectsCode(() => auth.updateAccountInfo(id, { username: "renamed", email: "new@example.com", emailCode: wrong }), /不正确/);
    rejectsCode(() => auth.updateAccountInfo(id, { username: "renamed", email: "new@example.com", emailCode: code() }), /错误次数过多/);
    clock += 61000;
    await auth.sendAccountEmailCode(session, "new@example.com");
    rejectsCode(() => auth.updateAccountInfo(id, { username: "other", email: "new@example.com", emailCode: code() }), /已被使用/);
    assert.equal(auth.updateAccountInfo(id, { username: "renamed", email: "new@example.com", emailCode: code() }).email, "new@example.com");
    assert.equal(auth.accountEmailVerificationStatus(id).retryAfter, 0);
    rejectsCode(() => auth.updateAccountInfo(id, { username: "renamed", email: "replay@example.com", emailCode: code() }), /先为当前邮箱获取/);
    await auth.sendAccountEmailCode(session, "expired@example.com");
    clock += 600001;
    rejectsCode(() => auth.updateAccountInfo(id, { username: "renamed", email: "expired@example.com", emailCode: code() }), /已过期/);
    await auth.sendAccountEmailCode(session, "");
    assert.equal(messages.at(-1)!.to, "new@example.com");
    assert.equal(auth.updateAccountInfo(id, { username: "renamed", email: "", emailCode: code() }).email, "");
    sender.mock.mockImplementation(async () => { throw new Error("SMTP unavailable"); });
    await assert.rejects(auth.sendAccountEmailCode(session, "failed@example.com"), (error: unknown) => error instanceof auth.AppError && error.status === 502);
    rejectsCode(() => auth.updateAccountInfo(id, { username: "renamed", email: "failed@example.com", emailCode: "123456" }), /先为当前邮箱获取/);
    mail.saveMailSettings({ ...smtp, enabled: false });
    assert.equal(auth.updateAccountInfo(id, { username: "renamed", email: "no-smtp@example.com" }).email, "no-smtp@example.com");
    mail.saveMailSettings(smtp); clock += 61000;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    sender.mock.mockImplementation(async () => { await gate; });
    otherToken = await auth.login("renamed", password);
    const otherSession = auth.sessionFor(otherToken)!;
    const pending = auth.sendAccountEmailCode(otherSession, "after-lock@example.com");
    auth.lockSession(otherToken); release();
    await assert.rejects(pending, (error: unknown) => error instanceof auth.AppError && error.status === 401);
    rejectsCode(() => auth.updateAccountInfo(id, { username: "renamed", email: "after-lock@example.com", emailCode: "123456" }), /先为当前邮箱获取/);
  } finally { auth.lockSession(token); auth.lockSession(otherToken); db().$client.close(); }
});
