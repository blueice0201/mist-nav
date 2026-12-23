import { memoMedia, memoMimeType } from "./memo";
import { privateAttachmentError } from "./private-attachments";
import type { UserProfile } from "./types";

export const isNotesAccessLocked = (userId: number) => userId === 1;
export function effectiveNotesAccess(userId: number, stored: UserProfile["notesAccess"]): UserProfile["notesAccess"] {
  // Keep the protected account enabled even on databases created before this policy.
  return isNotesAccessLocked(userId) ? "enabled" : stored;
}

export const NOTES_PAGE_SIZE = 20;
export const NOTE_PREVIEW_LENGTH = 6000;
export const NOTE_PASSWORD_MAX_LENGTH = 256;
export const NOTE_ACCESS_HINT_MAX_LENGTH = 60;
export const noteFileError = privateAttachmentError;
export const noteBodyPresent = (body: string) => /\S/.test(body);
export const noteDayKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const noteTimeFormatter = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const noteDateFormatter = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" });
export const noteTimeLabel = (date: Date) => noteTimeFormatter.format(date);
export function notePreviewTimeLabel(date: Date, today = new Date()) {
  const time = noteTimeLabel(date);
  return noteDayKey(date) === noteDayKey(today) ? time : `${noteDateFormatter.format(date)} ${time}`;
}
export const noteAttachmentUrl = (noteId: number, id: number) => `/api/notes/${noteId}/attachments/${id}`;

export function noteAttachmentMedia(name: string, mime = "", header?: Uint8Array) {
  const type = memoMimeType(mime, name, header);
  const media = memoMedia(type);
  const kind = media === "file" && /^audio\/[a-z0-9.+-]+$/.test(type) ? "audio" : media;
  return { type, kind } as const;
}

export type NoteAttachment = { id: number; name: string; type: string; size: number };
export type NotePasswordMode = "login" | "custom";
export type NoteAccessChanges = { accessPassword?: string | null; accessHint?: string };
export type Note = { passwordMode: NotePasswordMode | null; accessHint: string | null; locked: boolean; id: number; title: string; weigh: number; body: string; createdAt: number; updatedAt: number; pinned: boolean; archivedAt: number | null; attachments: NoteAttachment[] };
export type NoteSaveResult = { id: number; updatedAt: number; locked: boolean; accessHint: string | null };
export type NotesPage = { items: (Note & { truncated: boolean })[]; nextCursor: string | null };
export type NoteDraftAttachment = { kind: "file"; file: Blob; name: string; size: number } | { kind: "note" | "memo"; id: number; name: string; size: number; type?: string };

export type NoteLinkSummary = {
  id: number; token: string; url: string; expiresAt: number | null; hasPassword: boolean; createdAt: number;
  visitCount: number; visitorCount: number;
};
export type NoteLinkVisitorPage = {
  items: Array<{ ip: string; visitCount: number; firstSeenAt: number; lastSeenAt: number }>;
  visitCount: number; total: number; page: number; pageSize: number;
};
export function noteLinkVisitLabel({ visitCount, visitorCount }: Pick<NoteLinkSummary, "visitCount" | "visitorCount">) {
  return `浏览 ${visitCount.toLocaleString("zh-CN")} 次 · ${visitorCount.toLocaleString("zh-CN")} 个独立 IP`;
}

export const NOTE_LINK_TOKEN_LENGTH = 6;
export const noteSharePath = (token: string) => `/share/${token}`;
export function noteTitle(body: string) {
  const line = body.split("\n").map((item) => item.trim()).find((item) => item.length > 0);
  const title = line ? line.replace(/^#+\s*/, "").trim() : "";
  return title || "无标题笔记";
}

// A note that consists of a single image or single video and has no body text gets
// "图片" / "视频" as its title instead of the default "无标题笔记".
export function noteSingleMediaTitle(body: string, files: { name: string; type: string }[]): string | null {
  if (noteBodyPresent(body) || files.length !== 1) return null;
  const { kind } = noteAttachmentMedia(files[0].name, files[0].type);
  return kind === "image" ? "图片" : kind === "video" ? "视频" : null;
}

export function generateNoteTitle(body: string) {
  const text = body.trim();
  if (!text) return "";
  if (text.length <= 10) return text;
  const tenth = text[9];
  if (/[\p{P}\p{S}]/u.test(tenth)) {
    return text.slice(0, 9) + "...";
  }
  return text.slice(0, 10) + "...";
}
export function shareExpiryLabel(expiresAt: number | null) {
  if (expiresAt === null) return "永不过期";
  return new Date(expiresAt).toLocaleString("zh-CN", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
