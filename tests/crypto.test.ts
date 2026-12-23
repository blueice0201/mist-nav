import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRecoveryCodes, createTotpSecret, decrypt, deriveKeys, encrypt, generateTotp, recoveryCodeHash, verifyEqual, verifyTotp } from "../src/server/crypto";
import { deriveKeysUniversal } from "../src/server/crypto-universal";
import { credentialInput, httpUrl, normalizeTotpSecret, siteInput } from "../src/lib/validation";

test("encrypted credentials round-trip; tamper, wrong key and wrong record fail authentication", () => {
  const key = randomBytes(32); const secret = JSON.stringify({ password: "a-private-password", totpSecret: "JBSWY3DPEHPK3PXP" });
  const encrypted = encrypt(secret, key, "credential-a");
  assert.equal(decrypt(encrypted, key, "credential-a"), secret);
  assert.notEqual(encrypt(secret, key, "credential-a"), encrypted);
  assert.ok(!encrypted.includes("a-private-password"));
  assert.throws(() => decrypt(encrypted, key, "credential-b"));
  assert.throws(() => decrypt(encrypted, randomBytes(32), "credential-a"));
  const parts = encrypted.split("."); const bytes = Buffer.from(parts[3], "base64"); bytes[0] ^= 1; parts[3] = bytes.toString("base64");
  assert.throws(() => decrypt(parts.join("."), key, "credential-a"));
});

test("master-password derivation is stable per salt, and wrong passwords cannot verify", async () => {
  const salt = randomBytes(32).toString("hex");
  const first = await deriveKeys("a-long-master-password", salt); const again = await deriveKeys("a-long-master-password", salt); const wrong = await deriveKeys("a-different-password", salt);
  assert.deepEqual(first.key, again.key); assert.equal(first.key.length, 32);
  assert.ok(verifyEqual(first.verifier, again.verifier)); assert.ok(!verifyEqual(first.verifier, wrong.verifier));
  assert.ok(!verifyEqual(first.verifier, "00")); assert.notEqual(first.key.toString("hex"), first.verifier);
  const universal = await deriveKeysUniversal("a-long-master-password", salt);
  assert.equal(Buffer.from(universal.key).toString("hex"), first.key.toString("hex"));
  assert.equal(universal.verifier, first.verifier);
  universal.key.fill(0);
});

test("TOTP matches all RFC 6238 SHA1 test vectors and expires on 30-second boundaries", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  const vectors = [[59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"], [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"]] as const;
  for (const [seconds, expected] of vectors) {
    assert.equal(generateTotp(secret, seconds * 1000, 8).code, expected);
    assert.equal(generateTotp(secret, seconds * 1000).code, expected.slice(-6));
  }
  assert.equal(generateTotp(secret, 59000).expiresAt, 60000);
});

test("TOTP URI validation rejects unsupported algorithms and malformed secrets", () => {
  assert.equal(normalizeTotpSecret("otpauth://totp/test?secret=JBSWY3DPEHPK3PXP&algorithm=SHA1&digits=6&period=30"), "JBSWY3DPEHPK3PXP");
  assert.equal(normalizeTotpSecret("jbsw y3dp ehpk 3pxp"), "JBSWY3DPEHPK3PXP");
  assert.throws(() => normalizeTotpSecret("otpauth://totp/test?secret=JBSWY3DPEHPK3PXP&algorithm=SHA256"));
  assert.throws(() => normalizeTotpSecret("not-a-valid-secret"));
});

test("account TOTP accepts one adjacent time step, rejects replay and invalid codes", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; const time = 1234567890000; const step = Math.floor(time / 30000);
  assert.match(createTotpSecret(), /^[A-Z2-7]{32}$/); assert.notEqual(createTotpSecret(), createTotpSecret());
  for (const offset of [-1, 0, 1]) {
    const code = generateTotp(secret, time + offset * 30000).code;
    assert.equal(verifyTotp(secret, code, -1, time), step + offset);
    assert.equal(verifyTotp(secret, code, step + offset, time), null);
  }
  for (const offset of [-2, 2]) assert.equal(verifyTotp(secret, generateTotp(secret, time + offset * 30000).code, -1, time), null);
  for (const invalid of ["12345", "1234567", "abcdef", " 123456"]) assert.equal(verifyTotp(secret, invalid, -1, time), null);
});

test("recovery codes have independent random values and user-bound normalized hashes", () => {
  const { codes, hashes } = createRecoveryCodes("alice");
  assert.equal(new Set(codes).size, 10); assert.equal(new Set(hashes).size, 10);
  codes.forEach((code, index) => {
    assert.match(code, /^(?:[a-f0-9]{4}-){4}[a-f0-9]{4}$/); assert.match(hashes[index], /^[a-f0-9]{64}$/);
    assert.equal(recoveryCodeHash("alice", code.replace(/-/g, "").toUpperCase()), hashes[index]);
    assert.notEqual(recoveryCodeHash("bob", code), hashes[index]); assert.ok(!hashes[index].includes(code));
  });
});

test("site validation blocks executable URLs, embedded credentials, empty links and unbounded input", () => {
  assert.equal(httpUrl.safeParse("javascript:alert(1)").success, false);
  assert.equal(httpUrl.safeParse("https://user:password@example.com").success, false);
  assert.equal(httpUrl.safeParse("https://example.com/path").success, true);
  const input = { name: "Example", categoryId: null, credentialId: null, links: [] };
  assert.equal(siteInput.safeParse(input).success, false);
  assert.equal(siteInput.safeParse({ ...input, links: ["https://"] }).success, false);
  assert.equal(siteInput.safeParse({ ...input, links: ["https://example.com"] }).success, true);
  assert.equal(siteInput.safeParse({ ...input, links: [{ id: "old", label: "Main", url: "https://example.com" }] }).success, false);
  assert.equal(siteInput.safeParse({ ...input, links: ["javascript:alert(1)"] }).success, false);
  assert.equal(siteInput.safeParse({ ...input, links: ["https://user:password@example.com"] }).success, false);
  assert.equal(siteInput.safeParse({ ...input, links: Array(21).fill("https://example.com") }).success, false);
  assert.equal(credentialInput.safeParse({ title: "Site", username: "u", password: "1" }).success, true);
  assert.equal(credentialInput.safeParse({ title: "Site", username: "u", password: "abc" }).success, true);
});

test("space password requires at least 6 characters with letters and digits", async () => {
  const { spacePassword } = await import("../src/lib/account");
  assert.equal(spacePassword.safeParse("abc12").success, false);
  assert.equal(spacePassword.safeParse("abcdef").success, false);
  assert.equal(spacePassword.safeParse("123456").success, false);
  assert.equal(spacePassword.safeParse("abc123").success, true);
});
