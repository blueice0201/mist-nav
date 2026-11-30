import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import type { CloudMemo } from "../src/lib/memo";
import Database from "better-sqlite3";
import { existsSync, readFileSync } from "node:fs";

test("production memo API authenticates uploads and media ranges, rejects cross-site writes and persists after restart", { timeout: 90000 }, async () => {
  const project = resolve(__dirname, "../..");
  const filename = join(mkdtempSync(join(tmpdir(), "mist-memo-api-")), "vault.db");
  const socket = createServer(); await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
  const port = (socket.address() as { port: number }).port; await new Promise<void>((done) => socket.close(() => done()));
  const base = `http://127.0.0.1:${port}`; let child: ChildProcess | undefined; let cookie = "";
  const request = (path: string, options: RequestInit = {}, authenticated = true) => fetch(`${base}/api/${path}`, { ...options, headers: { Origin: base, ...(authenticated && cookie ? { Cookie: cookie } : {}), ...options.headers } });
  async function start() {
    let output = "";
    child = spawn(process.execPath, ["scripts/start.mjs"], { cwd: project, env: { ...process.env, PORT: String(port), BIND_HOST: "127.0.0.1", DATABASE_PATH: filename, COOKIE_SECURE: "false", NEXT_TELEMETRY_DISABLED: "1" }, stdio: "pipe" });
    child.stderr?.on("data", (chunk) => { output += String(chunk); });
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(output);
      try { if ((await request("session")).ok) return; } catch {}
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Memo test server did not start: ${output}`);
  }
  async function stop() {
    if (child && child.exitCode === null) { const stopped = new Promise<void>((done) => child!.once("exit", () => done())); child.kill(); await stopped; }
  }
  const account = { username: "admin", password: "memo-api-password-123", spaceName: "Memo test", spaceIcon: "mist" };
  const jsonBody = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  function upload(text: string, revision: number, ids: (string | number)[], files: [string, Blob, string][] = []) {
    const form = new FormData(); form.set("memo", JSON.stringify({ text, revision, ids }));
    for (const [id, blob, name] of files) form.append(id, blob, name);
    return form;
  }
  try {
    await start();
    assert.equal((await request("memo")).status, 401);
    const setup = await request("auth/setup", jsonBody(account)); assert.equal(setup.status, 200);
    cookie = setup.headers.get("set-cookie")!.split(";")[0];
    assert.equal((await request("memo", { method: "PUT", body: upload("", 0, []) }, false)).status, 401);
    assert.equal((await request("memo", { method: "PUT", headers: { Origin: "https://evil.example" }, body: upload("", 0, []) })).status, 403);
    assert.equal((await request("memo", { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 415);
    const uploadId = randomUUID(); const content = new Uint8Array([0, 1, 2, 3, 4, 5]);
    const response = await request("memo", { method: "PUT", body: upload("云端备忘录", 0, [uploadId], [[uploadId, new Blob([content], { type: "video/mp4" }), "中文视频.mp4"]]) });
    assert.equal(response.status, 200, await response.clone().text());
    const created = await response.json() as CloudMemo;
    const id = created.attachments[0].id;
    assert.ok(Number.isSafeInteger(id)); assert.equal(created.uploadedIds?.[uploadId], id);
    const inspect = new Database(filename, { readonly: true });
    const stored = inspect.prepare("SELECT data FROM attachments WHERE id = ?").get(id) as { data: string };
    inspect.close();
    const storedPath = join(resolve(filename, ".."), "attachments", stored.data);
    assert.equal(typeof stored.data, "string"); assert.deepEqual(new Uint8Array(readFileSync(storedPath)), content);
    assert.equal(created.revision, 1); assert.equal(created.attachments[0].size, 6);
    assert.equal((await request(`memo/attachments/${id}`, {}, false)).status, 401);
    const full = await request(`memo/attachments/${id}`); assert.equal(full.status, 200);
    assert.match(full.headers.get("cache-control")!, /no-store/); assert.equal(full.headers.get("content-type"), "video/mp4");
    assert.match(full.headers.get("content-disposition")!, /UTF-8''/);
    assert.deepEqual(new Uint8Array(await full.arrayBuffer()), content);
    for (const [range, expected, contentRange] of [["bytes=1-3", [1, 2, 3], "bytes 1-3/6"], ["bytes=-2", [4, 5], "bytes 4-5/6"], ["bytes=4-", [4, 5], "bytes 4-5/6"]] as const) {
      const partial = await request(`memo/attachments/${id}`, { headers: { Range: range } });
      assert.equal(partial.status, 206); assert.equal(partial.headers.get("content-range"), contentRange);
      assert.deepEqual([...new Uint8Array(await partial.arrayBuffer())], [...expected]);
    }
    assert.equal((await request(`memo/attachments/${id}`, { headers: { Range: "bytes=99-100" } })).status, 416);
    assert.equal((await request(`memo/attachments/${uploadId}`)).status, 404);
    assert.equal((await request("memo", { method: "PUT", body: upload("旧版本", 0, []) })).status, 409);
    const tooLarge = randomUUID();
    assert.equal((await request("memo", { method: "PUT", body: upload("不应保存", 1, [tooLarge], [[tooLarge, new Blob([new Uint8Array(50 * 1024 * 1024 + 1)]), "too-large.bin"]]) })).status, 413);
    assert.equal(((await (await request("memo")).json()) as CloudMemo).text, "云端备忘录");
    await stop(); await start();
    // Database-backed sessions remain valid after the process restarts.
    assert.equal((await request("memo")).status, 200);
    const login = await request("auth/login", jsonBody(account)); cookie = login.headers.get("set-cookie")!.split(";")[0];
    const restored = await (await request("memo")).json() as CloudMemo;
    assert.equal(restored.text, "云端备忘录"); assert.equal(restored.attachments[0].id, id);
    const emptyUpload = randomUUID();
    const emptyResponse = await request("memo", { method: "PUT", body: upload("云端备忘录", 1, [id, emptyUpload], [[emptyUpload, new Blob([]), "empty.txt"]]) });
    const emptyMemo = await emptyResponse.json() as CloudMemo;
    const emptyId = emptyMemo.attachments[1].id;
    const emptyFile = await request(`memo/attachments/${emptyId}`);
    assert.equal(emptyFile.status, 200); assert.equal((await emptyFile.arrayBuffer()).byteLength, 0);
    assert.equal((await request(`memo/attachments/${emptyId}`, { headers: { Range: "bytes=0-" } })).status, 416);
    const removed = await request("memo", { ...jsonBody({ revision: 2 }), method: "DELETE" }); assert.equal(removed.status, 200);
    assert.equal((await request(`memo/attachments/${id}`)).status, 404);
    assert.equal(existsSync(storedPath), false);
    assert.equal(((await (await request("memo")).json()) as CloudMemo).synced, false);
  } finally { await stop(); }
});
