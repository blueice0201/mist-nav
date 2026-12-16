import { PRIVATE_ATTACHMENT_COUNT, MAX_ATTACHMENT_FILE_SIZE, PRIVATE_ATTACHMENT_TOTAL_SIZE, privateAttachmentError } from "./private-attachments";

export const MEMO_FILE_LIMIT = MAX_ATTACHMENT_FILE_SIZE;
export const MEMO_TOTAL_LIMIT = PRIVATE_ATTACHMENT_TOTAL_SIZE;
export const MEMO_TEXT_LIMIT = 1500;
export const MEMO_ATTACHMENT_LIMIT = PRIVATE_ATTACHMENT_COUNT;
export const LEGACY_MEMO_ATTACHMENT_LIMIT = 100;

export type MemoAttachment = { id: string | number; name: string; type: string; size: number };
export type CloudMemo = { synced: boolean; text: string; revision: number; attachments: (MemoAttachment & { id: number })[]; uploadedIds?: Record<string, number> };

export function memoAttachmentId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const memoFileError = privateAttachmentError;
export function memoMimeType(value: string, name = "", header?: Uint8Array): string {
  const aliases: Record<string, string> = { "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg", "image/x-png": "image/png", "video/m4v": "video/x-m4v" };
  const normalized = value.split(";", 1)[0].trim().toLowerCase();
  const type = aliases[normalized] ?? normalized;
  if (type && !["application/octet-stream", "binary/octet-stream"].includes(type)) return type;
  const extensions: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", webm: "video/webm", ogv: "video/ogg" };
  const extension = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (extensions[extension]) return extensions[extension];
  if (header) {
    const starts = (...bytes: number[]) => bytes.every((byte, i) => header[i] === byte);
    const text = (start: number, end: number) => String.fromCharCode(...header.subarray(start, end));
    if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
    if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
    if (["GIF87a", "GIF89a"].includes(text(0, 6))) return "image/gif";
    if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
    if (starts(0x42, 0x4d)) return "image/bmp";
    if (starts(0, 0, 1, 0)) return "image/x-icon";
    if (starts(0x1a, 0x45, 0xdf, 0xa3)) return "video/webm";
    if (text(4, 8) === "ftyp") {
      const brand = text(8, 12);
      if (["avif", "avis"].includes(brand)) return "image/avif";
      if (["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(brand)) return "image/heic";
      return brand === "qt  " ? "video/quicktime" : "video/mp4";
    }
  }
  return type || "application/octet-stream";
}
export function memoMedia(value: string, name = "") {
  const type = memoMimeType(value, name);
  if (/^image\/(png|jpeg|gif|webp|avif|bmp|x-icon|vnd.microsoft.icon)$/.test(type)) return "image";
  if (/^video\/(mp4|webm|ogg|quicktime|x-m4v)$/.test(type)) return "video";
  return "file";
}
export function memoSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

