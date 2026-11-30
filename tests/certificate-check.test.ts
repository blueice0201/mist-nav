import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CertificateProbe } from "../src/server/monitor-network";

test("manual certificate checks isolate targets, persist results and reject unauthorized, concurrent or stale checks", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-certificate-check-")), "vault.db");
  const { register, sessionFor, lockSession, AppError } = await import("../src/server/auth");
  const { saveCertificate, requireCertificate } = await import("../src/server/repository");
  const { monitorCertificate } = await import("../src/server/monitor");
  const { setCertificateAccess } = await import("../src/server/admin");
  const { db } = await import("../src/server/db");
  const token = await register({ username: "admin", password: "certificate-check-123", spaceName: "Test", spaceIcon: "mist", spaceDescription: "" }, true);
  const userId = sessionFor(token)!.userId;
  try {
    const input = { name: "Selected", url: "https://example.com", notifyEmail: "alerts@example.com" };
    const id = saveCertificate(input, userId);
    const otherId = saveCertificate({ ...input, name: "Other", url: "https://example.org" }, userId);
    const now = Date.now();
    const result: CertificateProbe = { issuer: "Test CA", validFrom: now - 86400000, expiresAt: now + 86400000, fingerprint: "test", status: 1, checkError: "" };
    const calls: string[] = [];
    const deps = {
      now: () => now,
      certificate: async (url: string) => { calls.push(url); return result; },
      mailEnabled: () => true,
      send: async () => { assert.fail("Manual checks should not send email"); },
    };
    const checked = await monitorCertificate(id, userId, deps);
    assert.deepEqual(calls, [input.url]);
    assert.equal(checked.status, 1); assert.equal(checked.checkedAt, now);
    assert.equal(checked.expiresAt, result.expiresAt); assert.equal(checked.issuer, "Test CA");
    assert.equal(requireCertificate(otherId, userId).checkedAt, null);
    const failed = await monitorCertificate(id, userId, { ...deps, now: () => now + 1, certificate: async () => { throw new Error("TLS timeout"); } });
    assert.equal(failed.status, 0); assert.equal(failed.checkedAt, now + 1); assert.equal(failed.checkError, "TLS timeout");

    const hasStatus = (status: number) => (error: unknown) => error instanceof AppError && error.status === status;
    await assert.rejects(monitorCertificate(999999, userId, deps), hasStatus(404));
    await assert.rejects(monitorCertificate(id, userId + 1, deps), hasStatus(403));
    // A valid user with certificate access must still be denied another owner's row.
    const outsider = db().$client.prepare("INSERT INTO users (username, role, email, certificate_access, salt, verifier, space_name, space_icon, space_description, auth_ref, created_at) SELECT 'outsider', 'user', '', 'enabled', salt, verifier, 'Other', 'mist', '', 'outsider-auth', created_at FROM users WHERE id = ? RETURNING id").get(userId) as { id: number };
    await assert.rejects(monitorCertificate(id, outsider.id, deps), hasStatus(404));

    let finish!: (value: CertificateProbe) => void;
    const pending = monitorCertificate(id, userId, { ...deps, certificate: () => new Promise<CertificateProbe>((resolve) => { finish = resolve; }) });
    await assert.rejects(monitorCertificate(id, userId, deps), hasStatus(409));
    finish(result); await pending;
    assert.equal(calls.length, 1);

    await assert.rejects(monitorCertificate(id, userId, { ...deps, certificate: async () => {
      saveCertificate({ ...input, url: "https://changed.example.com" }, userId, id);
      return result;
    } }), hasStatus(409));
    assert.equal(requireCertificate(id, userId).checkedAt, null);
    setCertificateAccess(userId, userId, "disabled");
    await assert.rejects(monitorCertificate(id, userId, deps), hasStatus(403));
    setCertificateAccess(userId, userId, "enabled");
    await assert.rejects(monitorCertificate(id, userId, { ...deps, certificate: async () => {
      setCertificateAccess(userId, userId, "disabled"); return result;
    } }), hasStatus(403));
    setCertificateAccess(userId, userId, "enabled");
    assert.equal(requireCertificate(id, userId).checkedAt, null);
  } finally { lockSession(token); db().$client.close(); }
});
