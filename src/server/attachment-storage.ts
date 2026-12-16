import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, mkdirSync, openSync, readSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { attachmentsDirectory } from "./data-paths";

export const attachmentDir = attachmentsDirectory;
export function attachmentDirectory() {
  return attachmentDir();
}

export function attachmentPath(path: string) {
  if (!/^[1-9]\d*\/[0-9a-f-]{36}$/.test(path)) throw new Error("Invalid attachment storage path");
  return resolve(attachmentDirectory(), path);
}

export function allocateAttachmentFile(userId: number) {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("Invalid attachment owner");
  const now = new Date();
  const date = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  const path = `${date}/${randomUUID()}`;
  const filename = attachmentPath(path);
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  return { path, filename };
}

export function writeAttachmentFile(userId: number, data: Uint8Array) {
  const { path, filename } = allocateAttachmentFile(userId);
  try { writeFileSync(filename, data, { flag: "wx", mode: 0o600, flush: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") removeAttachmentFiles([path]); throw error; }
  return path;
}

export function removeAttachmentFiles(paths: string[]) {
  for (const path of paths) {
    try { unlinkSync(attachmentPath(path)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("Failed to remove attachment file", error); }
  }
}

export function attachmentFileInfo(path: string) {
  const filename = attachmentPath(path);
  const descriptor = openSync(filename, "r");
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile()) throw new Error("Attachment is not a regular file");
    const header = Buffer.alloc(Math.min(32, stat.size));
    readSync(descriptor, header, 0, header.length, 0);
    return { filename, size: stat.size, header };
  } finally { closeSync(descriptor); }
}
