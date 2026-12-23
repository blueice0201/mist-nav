import busboy from "busboy";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { TextDecoder } from "node:util";
import { PRIVATE_ATTACHMENT_COUNT, PRIVATE_ATTACHMENT_FILE_SIZE, PRIVATE_ATTACHMENT_TOTAL_SIZE } from "../lib/private-attachments";
import { AppError } from "./auth";
import { getObjectStorage } from "./storage/provider";
import { newStorageKey } from "./storage/keys";
import type { StagedNote } from "./notes";

async function deleteStoredObjects(storage: Awaited<ReturnType<typeof getObjectStorage>>, keys: string[]) {
  await Promise.all(keys.map((key) => storage.delete(key).catch(() => {})));
}

export async function withNodeNoteUpload<T>(request: Request, _userId: number, bodyBudget: number, action: (payload: StagedNote) => T | Promise<T>): Promise<T> {
  const contentType = request.headers.get("content-type");
  if (!contentType?.startsWith("multipart/form-data;")) throw new AppError("请使用笔记表单上传", 415);
  if (!request.body) throw new AppError("笔记内容为空");
  const quotaError = () => new AppError("笔记正文超出个人空间剩余容量", 413, "STORAGE_QUOTA_EXCEEDED");
  const totalBudget = bodyBudget + PRIVATE_ATTACHMENT_TOTAL_SIZE + 512 * 1024;
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > totalBudget) throw quotaError();
  const invalidForm = () => new AppError("笔记表单无效");
  const storage = await getObjectStorage();
  let parser;
  try {
    parser = busboy({ headers: { "content-type": contentType }, defParamCharset: "utf8",
      limits: { files: PRIVATE_ATTACHMENT_COUNT + 1, fields: 1, parts: PRIVATE_ATTACHMENT_COUNT + 3, fieldSize: 4096 } });
  } catch { throw invalidForm(); }
  const uploads: StagedNote["uploads"] = new Map();
  const written: string[] = [];
  const tasks: Promise<void>[] = [];
  const signal = request.signal;
  let manifest: unknown; let text = ""; let hasBody = false; let seenManifest = false; let attachmentsSize = 0;
  let failure: unknown;
  const fail = (error: unknown) => {
    if (failure) return;
    failure = error;
    queueMicrotask(() => parser.destroy(failure as Error));
  };
  parser.on("field", (name, value, { valueTruncated }) => {
    if (name !== "manifest" || seenManifest || valueTruncated) { fail(invalidForm()); return; }
    seenManifest = true;
    try { manifest = JSON.parse(value); } catch { fail(invalidForm()); }
  });
  parser.on("file", (key, part, { filename, mimeType }) => {
    part.on("error", () => {});
    if (failure) { part.resume(); return; }
    if (key === "body" && !hasBody) {
      hasBody = true;
      tasks.push((async () => {
        const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
        const chunks: string[] = []; let size = 0;
        for await (const bytes of part) {
          size += bytes.length;
          if (size > bodyBudget) throw quotaError();
          try { chunks.push(decoder.decode(bytes, { stream: true })); }
          catch { throw new AppError("笔记正文必须是 UTF-8 文本"); }
        }
        try { chunks.push(decoder.decode()); }
        catch { throw new AppError("笔记正文必须是 UTF-8 文本"); }
        text = chunks.join("");
        if (text.includes("\0")) throw new AppError("笔记正文不能包含空字符");
      })().catch(fail));
      return;
    }
    if (!/^file-[0-9]$/.test(key) || uploads.has(key) || !filename || filename.length > 255) { fail(invalidForm()); return; }
    const data = newStorageKey();
    const file = { name: filename, type: (mimeType || "application/octet-stream").slice(0, 128), size: 0, data };
    uploads.set(key, file);
    const counted = async function* () {
      for await (const bytes of part) {
        signal.throwIfAborted();
        const chunk = bytes instanceof Uint8Array ? bytes : Buffer.from(bytes);
        file.size += chunk.byteLength;
        attachmentsSize += chunk.byteLength;
        if (file.size > PRIVATE_ATTACHMENT_FILE_SIZE) throw new AppError(`“${file.name}”超过单个附件 50MB 的限制`, 413);
        if (attachmentsSize > PRIVATE_ATTACHMENT_TOTAL_SIZE) throw new AppError("附件总大小不能超过 100MB", 413);
        yield chunk;
      }
    };
    tasks.push((async () => {
      await storage.put({ key: data, body: counted(), contentType: file.type, size: file.size });
      written.push(data);
    })().catch(fail));
  });
  parser.on("filesLimit", () => fail(new AppError(`最多添加 ${PRIVATE_ATTACHMENT_COUNT} 个附件`, 413)));
  parser.on("partsLimit", () => fail(invalidForm()));
  parser.on("fieldsLimit", () => fail(invalidForm()));
  let received = 0;
  const meter = new Transform({ transform(chunk: Buffer, _encoding, next) {
    received += chunk.length;
    if (received > totalBudget) return next(quotaError());
    next(null, chunk);
  } });
  const stream = Readable.fromWeb(request.body as import("node:stream/web").ReadableStream<Uint8Array>);
  let committed = false;
  try {
    try { await pipeline(stream, meter, parser, { signal }); }
    catch (error) { if (error instanceof AppError) failure ??= error; else failure ??= invalidForm(); }
    await Promise.all(tasks);
    if (failure) throw failure;
    if (!hasBody || !seenManifest) throw invalidForm();
    signal.throwIfAborted();
    const result = await action({ body: text, manifest, uploads });
    committed = true;
    return result;
  } finally {
    if (!committed) await deleteStoredObjects(storage, written);
  }
}

