import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

test("public registration requires an email-bound single-use code only with SMTP configured", async (t) => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-signup-mail-")), "vault.db");
  const auth = await import("../src/server/auth");
  const mail = await import("../src/server/mail-settings");
  const { db } = await import("../src/server/db");
  const { emailVerifications } = await import("../src/server/schema");
  const { saveSiteSettings } = await import("../src/server/site-settings");
  const { defaultSiteSettings } = await import("../src/lib/site-settings");
  const smtp = { enabled: true, host: "smtp.example.com", port: 465, security: "tls" as const, username: "", from: "sender@example.com" };
  const profile = { spaceName: "Email space", spaceIcon: "mist", spaceDescription: "", password: "signup-code-password-2026" };
  const signup = { ...profile, username: "member", email: "member@example.com" };
  const messages: { to: string; code: string }[] = [];
  const sender = t.mock.method(mail, "sendNotification", async (to: string, _subject: string, text: string) => {
    messages.push({ to, code: text.match(/验证码：(\d{6})/)![1] });
  });
  const tokens: string[] = [];
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);

  try {
    mail.saveMailSettings(smtp);
    tokens.push(await auth.register({ ...profile, username: "owner" }, true));
    await assert.rejects(auth.sendRegistrationEmailCode(signup.email), { status: 403 });
    saveSiteSettings({ ...defaultSiteSettings, registrationOpen: true });

    mail.saveMailSettings({ ...smtp, username: "needs-password" });
    assert.equal(auth.registrationEmailVerificationEnabled(), false);
    await assert.rejects(auth.sendRegistrationEmailCode(signup.email), { code: "EMAIL_VERIFICATION_UNAVAILABLE" });
    tokens.push(await auth.register({ ...profile, username: "incomplete" }));
    mail.saveMailSettings({ ...smtp, enabled: false, host: "", from: "" });
    tokens.push(await auth.register({ ...profile, username: "disabled" }));

    mail.saveMailSettings(smtp);
    assert.equal(auth.registrationEmailVerificationEnabled(), true);
    await assert.rejects(auth.register({ ...profile, username: "noemail" }), { code: "REGISTRATION_EMAIL_VERIFICATION_REQUIRED" });
    await assert.rejects(auth.register(signup), { code: "REGISTRATION_EMAIL_VERIFICATION_REQUIRED" });
    const { challenge } = await auth.sendRegistrationEmailCode(signup.email);
    assert.equal(messages.at(-1)!.to, signup.email);
    const persisted = db().select().from(emailVerifications).where(eq(emailVerifications.id, `registration:${signup.email}`)).get();
    assert.equal(persisted?.email, signup.email);
    assert.equal(persisted?.challenge, challenge);
    assert.ok(persisted?.codeHash);
    const emailCode = messages.at(-1)!.code;
    await assert.rejects(auth.sendRegistrationEmailCode(signup.email.toUpperCase()), { status: 429 });
    assert.equal(messages.length, 1);
    const verified = { ...signup, emailCode, emailChallenge: challenge };
    await assert.rejects(auth.register({ ...verified, email: "other@example.com" }), /先为当前邮箱获取/);
    await assert.rejects(auth.register({ ...verified, emailChallenge: randomUUID() }), /先为当前邮箱获取/);
    const wrong = emailCode === "000000" ? "000001" : "000000";
    for (let attempt = 0; attempt < 5; attempt++) await assert.rejects(auth.register({ ...verified, emailCode: wrong }), /不正确/);
    await assert.rejects(auth.register(verified), /错误次数过多/);

    clock += 61000;
    const renewed = await auth.sendRegistrationEmailCode(signup.email);
    const renewedInput = { ...signup, emailCode: messages.at(-1)!.code, emailChallenge: renewed.challenge };
    const results = await Promise.allSettled([auth.register(renewedInput), auth.register({ ...renewedInput, username: "concurrent" })]);
    for (const result of results) if (result.status === "fulfilled") tokens.push(result.value);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    await assert.rejects(auth.register({ ...renewedInput, username: "replay" }), /先为当前邮箱获取/);

    clock += 61000;
    const expiring = await auth.sendRegistrationEmailCode(signup.email);
    clock += 600001;
    await assert.rejects(auth.register({ ...signup, username: "expired", emailCode: messages.at(-1)!.code, emailChallenge: expiring.challenge }), /已过期/);
    sender.mock.mockImplementation(async () => { throw new Error("SMTP failure"); });
    await assert.rejects(auth.sendRegistrationEmailCode(signup.email), { status: 502 });
    await assert.rejects(auth.register({ ...signup, username: "failed", emailCode: "123456", emailChallenge: randomUUID() }), { code: "REGISTRATION_EMAIL_VERIFICATION_REQUIRED" });
  } finally {
    for (const token of tokens) auth.lockSession(token);
    db().$client.close();
  }
});
