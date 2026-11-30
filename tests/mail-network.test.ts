import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:tls";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";

test("real TLS certificate inspection and encrypted SMTP credentials send a message through TLS", async () => {
  const root = resolve(__dirname, "../..");
  const certPath = join(root, "tests/fixtures/monitor-cert.pem");
  const key = readFileSync(join(root, "tests/fixtures/monitor-key.pem")); const cert = readFileSync(certPath);
  const filename = join(mkdtempSync(join(tmpdir(), "mist-mail-network-")), "vault.db"); process.env.DATABASE_PATH = filename;
  let authenticated = false; let received = "";
  const server = createServer({ key, cert }, (socket) => {
    socket.on("error", () => {}); socket.write("220 localhost ESMTP\r\n");
    let pending = ""; let inData = false;
    socket.on("data", (chunk) => {
      pending += String(chunk);
      while (pending.includes("\r\n")) {
        const index = pending.indexOf("\r\n"); const line = pending.slice(0, index); pending = pending.slice(index + 2);
        if (inData) {
          if (line === ".") { inData = false; socket.write("250 accepted\r\n"); }
          else received += `${line}\n`;
        } else if (line.startsWith("EHLO")) socket.write("250-localhost\r\n250 AUTH PLAIN\r\n");
        else if (line.startsWith("AUTH PLAIN ")) {
          authenticated = Buffer.from(line.slice(11), "base64").toString().includes("smtp-network-secret"); socket.write(authenticated ? "235 authenticated\r\n" : "535 rejected\r\n");
        } else if (line === "DATA") { inData = true; socket.write("354 continue\r\n"); }
        else if (line === "QUIT") { socket.end("221 bye\r\n"); }
        else socket.write("250 ok\r\n");
      }
    });
  });
  server.on("tlsClientError", () => {});
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const previous = process.env.MONITOR_ALLOW_PRIVATE_NETWORK; process.env.MONITOR_ALLOW_PRIVATE_NETWORK = "true";
  try {
    const { probeCertificate } = await import("../src/server/monitor-network");
    const inspected = await probeCertificate(`https://127.0.0.1:${port}`);
    assert.equal(inspected.issuer, "localhost"); assert.ok(inspected.expiresAt > inspected.validFrom); assert.ok(inspected.fingerprint);
    assert.equal(inspected.status, 0); assert.match(inspected.checkError, /SELF_SIGNED/);
    const { saveMailSettings } = await import("../src/server/mail-settings");
    saveMailSettings({ enabled: true, host: "127.0.0.1", port, security: "tls", username: "sender", password: "smtp-network-secret", from: "sender@example.com" });
    const code = `require('./.test-build/src/server/mail-settings').sendNotification('recipient@example.com', 'TLS integration test', 'Test body').then(() => { require('./.test-build/src/server/db').db().$client.close(); }).catch(() => process.exit(1));`;
    const child = spawn(process.execPath, ["-e", code], { cwd: root, env: { ...process.env, DATABASE_PATH: filename, NODE_EXTRA_CA_CERTS: certPath }, stdio: "pipe" });
    let error = ""; child.stderr.on("data", (chunk) => { error += String(chunk); });
    const status = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    assert.equal(status, 0, error); assert.equal(authenticated, true); assert.match(received, /Test body/); assert.match(received, /recipient@example.com/);
    // Run outside the repository so the cron entry cannot resolve packages from the checkout.
    const isolated = mkdtempSync(join(tmpdir(), "mist-standalone-"));
    cpSync(join(root, ".next/standalone"), isolated, { recursive: true, dereference: true });
    try {
      const jobDb = join(mkdtempSync(join(tmpdir(), "mist-job-")), "vault.db");
      for (const task of ["sites", "certificates"]) {
        const run = spawnSync(process.execPath, ["scripts/monitor.mjs", task], { cwd: isolated, env: { ...process.env, DATABASE_PATH: jobDb, NODE_PATH: "" }, encoding: "utf8" });
        assert.equal(run.status, 0, run.stderr); assert.equal(JSON.parse(run.stdout).checked, 0);
      }
    } finally {
      rmSync(isolated, { recursive: true, force: true });
    }
  } finally {
    if (previous === undefined) delete process.env.MONITOR_ALLOW_PRIVATE_NETWORK; else process.env.MONITOR_ALLOW_PRIVATE_NETWORK = previous;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
