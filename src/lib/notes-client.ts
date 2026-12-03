import type { NoteAccessChanges, NoteDraftAttachment, NoteLinkSummary, NoteSaveResult } from "./notes";
import { ApiError } from "./utils";

export async function notesRequest<T>(path = "", options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/notes${path}`, { ...options, cache: "no-store" });
  const data = await response.json().catch(() => null);
  if (response.status === 401) window.dispatchEvent(new Event("mist:locked"));
  if (response.status === 403 && data?.code === "NOTES_ACCESS_DENIED") window.dispatchEvent(new Event("mist:notes-disabled"));
  if (!response.ok) throw new ApiError(data?.error || (response.status === 413 ? "请求过大，请检查附件或服务器上传限制" : "操作未完成，请重试"), data?.code);
  return data as T;
}

export function writeNote(body: string, attachments: NoteDraftAttachment[], edit?: { id: number; revision: number }, access: NoteAccessChanges = {}, title = "") {
  const form = new FormData();
  const items = attachments.map((file, index) => file.kind === "file" ? { kind: "file", key: `file-${index}` } : { kind: file.kind, id: file.id });
  form.append("manifest", JSON.stringify({ items, revision: edit?.revision, ...access, title }));
  form.append("body", new Blob([body], { type: "text/plain;charset=utf-8" }), "note.txt");
  attachments.forEach((file, index) => { if (file.kind === "file") form.append(`file-${index}`, file.file, file.name); });
  return notesRequest<NoteSaveResult>(edit ? `/${edit.id}` : "", { method: edit ? "PUT" : "POST", body: form });
}

export function reorderNotes(ids: number[]) {
  return notesRequest<{ ok: true }>("/order", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) });
}

export async function listNoteLinks(noteId: number) {
  return notesRequest<NoteLinkSummary[]>(`/${noteId}/shares`);
}

export async function createNoteLink(noteId: number, input: { expiresAt?: number | null; accessPassword?: string | null }) {
  return notesRequest<NoteLinkSummary>(`/${noteId}/shares`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
}

export async function deleteNoteLink(noteId: number, linkId: number) {
  return notesRequest<{ ok: true }>(`/${noteId}/shares/${linkId}`, { method: "DELETE" });
}
