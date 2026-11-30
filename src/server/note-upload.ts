import { PRIVATE_ATTACHMENT_COUNT, PRIVATE_ATTACHMENT_FILE_SIZE, PRIVATE_ATTACHMENT_TOTAL_SIZE } from "../lib/private-attachments";
import { AppError } from "./auth";
import { isCloudflareTarget } from "./runtime";
import { getObjectStorage } from "./storage/provider";
import { newStorageKey } from "./storage/keys";
import type { StagedNote } from "./notes";
import { CLOUDFLARE_ATTACHMENT_FILE_SIZE } from "../lib/private-attachments";

function isBlob(value: FormDataEntryValue | null): value is File {
  return typeof value === "object" && value !== null && typeof (value as Blob).arrayBuffer === "function";
}

function contentLength(request: Request, totalBudget: number) {
  const value = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(value) && value > totalBudget) throw new AppError("笔记附件总大小超过限制", 413, "STORAGE_QUOTA_EXCEEDED");
}

async function withFormDataNoteUpload<T>(request: Request, userId: number, bodyBudget: number, action: (payload: StagedNote) => T | Promise<T>): Promise<T> {
  const contentType = request.headers.get("content-type");
  if (!contentType?.startsWith("multipart/form-data;")) throw new AppError("请使用笔记表单上传", 415);
  const totalBudget = bodyBudget + PRIVATE_ATTACHMENT_TOTAL_SIZE + 512 * 1024;
  contentLength(request, totalBudget);
  let form: FormData;
  try { form = await request.formData(); }
  catch { throw new AppError("笔记表单无效"); }

  const invalidForm = () => new AppError("笔记表单无效");
  const manifests = form.getAll("manifest");
  const bodies = form.getAll("body");
  if (manifests.length !== 1 || typeof manifests[0] !== "string" || bodies.length !== 1 || !isBlob(bodies[0])) throw invalidForm();
  let manifest: unknown;
  try { manifest = JSON.parse(manifests[0]); } catch { throw invalidForm(); }

  const bodyBytes = new Uint8Array(await bodies[0].arrayBuffer());
  if (bodyBytes.byteLength > bodyBudget) throw new AppError("笔记正文超出个人空间剩余容量", 413, "STORAGE_QUOTA_EXCEEDED");
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bodyBytes); }
  catch { throw new AppError("笔记正文必须是 UTF-8 文本"); }
  if (text.includes("\0")) throw new AppError("笔记正文不能包含空字符");

  const uploads: StagedNote["uploads"] = new Map();
  const entries = [...form.entries()].filter(([key]) => key !== "manifest" && key !== "body");
  if (entries.length > PRIVATE_ATTACHMENT_COUNT) throw new AppError(`最多添加 ${PRIVATE_ATTACHMENT_COUNT} 个附件`, 413);
  const storage = await getObjectStorage();
  const written: string[] = [];
  let attachmentsSize = 0;
  let committed = false;
  try {
    for (const [key, value] of entries) {
      if (!/^file-[0-9]$/.test(key) || uploads.has(key) || !isBlob(value)) throw invalidForm();
      const name = value.name ?? "";
      if (!name || name.length > 255) throw invalidForm();
      const bytes = new Uint8Array(await value.arrayBuffer());
      const fileLimit = isCloudflareTarget() ? CLOUDFLARE_ATTACHMENT_FILE_SIZE : PRIVATE_ATTACHMENT_FILE_SIZE;
      if (bytes.byteLength > fileLimit) throw new AppError(`“${name}”超过单个附件 ${fileLimit / (1024 * 1024)}MB 的限制`, 413);
      attachmentsSize += bytes.byteLength;
      if (attachmentsSize > PRIVATE_ATTACHMENT_TOTAL_SIZE) throw new AppError("附件总大小不能超过 100MB", 413);
      const data = newStorageKey();
      const type = (value.type || "application/octet-stream").slice(0, 128);
      await storage.put({ key: data, body: bytes, contentType: type, size: bytes.byteLength });
      written.push(data);
      uploads.set(key, { name, type, size: bytes.byteLength, data });
    }
    request.signal.throwIfAborted();
    const result = await action({ body: text, manifest, uploads });
    committed = true;
    return result;
  } finally {
    if (!committed) await Promise.all(written.map((key) => storage.delete(key).catch(() => {})));
  }
}

export async function withNoteUpload<T>(request: Request, _userId: number, bodyBudget: number, action: (payload: StagedNote) => T | Promise<T>): Promise<T> {
  if (isCloudflareTarget()) return withFormDataNoteUpload(request, _userId, bodyBudget, action);
  const { withNodeNoteUpload } = await import("./note-upload-node");
  return withNodeNoteUpload(request, _userId, bodyBudget, action);
}
