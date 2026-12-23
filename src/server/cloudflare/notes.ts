import { AppError, assertActiveSession, getUser, requireNotesAccess, type CloudSession } from "./auth";
import { cloudflareDatabase } from "./db";
import { deriveKeysUniversal, randomBytesUniversal } from "../crypto-universal";
import { cloudflareStorage as getObjectStorage } from "./context";
import { attachmentStorageKey } from "../storage/attachment-key";

import { NOTE_ACCESS_HINT_MAX_LENGTH, NOTES_PAGE_SIZE, NOTE_PREVIEW_LENGTH, type NoteAccessChanges, type Note, type NoteSaveResult, type NotesPage, noteSingleMediaTitle, noteTitle } from "../../lib/notes";
import { z } from "zod";

function requirement(value: unknown) { const text = value === null || value === undefined ? null : String(value); if (!text) return null; const index = text.indexOf("\n"); return index >= 0 ? text.slice(0, index) : text; }
function hint(value: unknown) { const text = value === null || value === undefined ? null : String(value); if (!text) return null; const index = text.indexOf("\n"); return index >= 0 ? text.slice(index + 1) || null : null; }
function note(row: Record<string, unknown>, attachments: Note["attachments"], session?: CloudSession): Note {
  const password = requirement(row.access_password); const locked = !!password && session?.unlockedNotes?.get(Number(row.id)) !== password;
  return { id: Number(row.id), title: String(row.title ?? ""), weigh: Number(row.weigh ?? 0), body: locked ? "" : String(row.body), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), pinned: !!row.pinned, archivedAt: row.archived_at === null ? null : Number(row.archived_at), passwordMode: password ? (password.startsWith("login:") ? "login" : "custom") : null, accessHint: hint(row.access_password), locked, attachments };
}
async function attachmentsFor(userId: number, noteId: number) { return (await (await cloudflareDatabase()).query<Record<string, unknown>>("SELECT id,name,type,size FROM attachments WHERE user_id=? AND note_id=? ORDER BY position,id", [userId,noteId])).map((row) => ({ id: Number(row.id), name: String(row.name), type: String(row.type), size: Number(row.size) })); }
async function loadNote(userId: number, id: number) { const row = await (await cloudflareDatabase()).first<Record<string, unknown>>("SELECT * FROM notes WHERE id=? AND user_id=?", [id,userId]); if (!row) throw new AppError("笔记不存在",404); return row; }
function cursorOffset(cursor?: string) { if (!cursor) return 0; const value = Number(cursor); return Number.isSafeInteger(value) && value >= 0 ? value : 0; }
export async function listNotes(userId: number, query: { q?: string; from?: number; to?: number; archived?: boolean; cursor?: string; sort?: "updated" | "created" | "title" | "weigh" }, session: CloudSession): Promise<NotesPage> {
  const order = query.sort === "title" ? "pinned DESC,lower(title) ASC,id ASC" : query.sort === "weigh" ? "pinned DESC,weigh DESC,id DESC" : query.sort === "created" ? "pinned DESC,created_at DESC,id DESC" : "pinned DESC,updated_at DESC,id DESC";
  await requireNotesAccess(userId); const rows = await (await cloudflareDatabase()).query<Record<string, unknown>>(`SELECT * FROM notes WHERE user_id=? ORDER BY ${order}`, [userId]);
  const q = query.q?.trim().toLowerCase(); const filtered = rows.filter((row) => (query.archived === undefined || (!!row.archived_at) === query.archived) && (query.from === undefined || Number(row.updated_at) >= query.from) && (query.to === undefined || Number(row.updated_at) < query.to) && (!q || String(row.body).toLowerCase().includes(q) || String(row.title ?? "").toLowerCase().includes(q)));
  const offset = cursorOffset(query.cursor); const page = filtered.slice(offset, offset + NOTES_PAGE_SIZE); const items = await Promise.all(page.map(async (row) => { const files = await attachmentsFor(userId, Number(row.id)); const value = note(row, files, session); return { ...value, truncated: value.locked ? false : value.body.length > NOTE_PREVIEW_LENGTH }; }));
  return { items, nextCursor: offset + page.length < filtered.length ? String(offset + page.length) : null };
}
export async function getNote(userId: number, id: number, session: CloudSession, reveal = false) { const row = await loadNote(userId,id); const files = await attachmentsFor(userId,id); const value = note(row,files,session); if (reveal && value.locked) value.body = String(row.body); return value; }
export async function getNoteAttachment(userId:number,noteId:number,id:number,session:CloudSession){ const row=await loadNote(userId,noteId); const password=requirement(row.access_password); if(password && session.unlockedNotes?.get(noteId)!==password) throw new AppError("笔记已锁定，请先解锁",423,"NOTE_LOCKED"); const file=await (await cloudflareDatabase()).first<Record<string,unknown>>("SELECT * FROM attachments WHERE id=? AND note_id=? AND user_id=?",[id,noteId,userId]); if(!file) throw new AppError("附件不存在",404); return file; }
export async function noteBodyBudget(userId:number,id:number|undefined,session:CloudSession){ void id; void session; const user=await getUser(userId); return Math.max(0,(user?.storageQuotaMb??0)*1024*1024-(user?.storageUsedBytes??0)); }
export async function makeNotePassword(password:string|null|undefined){ if(password==null)return password; const salt=Array.from(randomBytesUniversal(32),b=>b.toString(16).padStart(2,"0")).join(""); if(password==="")return `login:${salt}`; const {verifier}=await deriveKeysUniversal(password,salt); return `custom:${salt}:${verifier}`; }
async function readable(userId:number,id:number,session:CloudSession){ const row=await loadNote(userId,id); const pass=requirement(row.access_password); if(pass && session.unlockedNotes?.get(id)!==pass) throw new AppError("笔记已锁定，请先解锁",423,"NOTE_LOCKED"); return row; }
export async function unlockNote(session:CloudSession,id:number,password:string){ await assertActiveSession(session); const row=await loadNote(session.userId,id); const pass=requirement(row.access_password); if(!pass)return; let valid=false; if(pass.startsWith("login:")){const user=await getUser(session.userId); if(user){const derived=await deriveKeysUniversal(password,user.salt); valid=derived.verifier===user.verifier; derived.key.fill(0);}} else {const [,salt,verifier]=pass.split(":"); valid=(await deriveKeysUniversal(password,salt)).verifier===verifier;} if(!valid)throw new AppError("访问密码不正确",400,"NOTE_PASSWORD_INVALID"); (session.unlockedNotes??=new Map()).set(id,pass); }
export function relockNote(session:CloudSession,id:number){session.unlockedNotes?.delete(id); return {ok:true};}
export async function updateNoteAccess(session:CloudSession,id:number,input:NoteAccessChanges){ await assertActiveSession(session); const row=await loadNote(session.userId,id); const old=requirement(row.access_password); const password=input.accessPassword===undefined?old:await makeNotePassword(input.accessPassword); const access=password && input.accessHint?`${password}\n${input.accessHint}`:password; await (await cloudflareDatabase()).execute("UPDATE notes SET access_password=?,updated_at=? WHERE id=? AND user_id=?",[access,Date.now(),id,session.userId]); session.unlockedNotes?.delete(id); return {id,accessHint:hint(access)}; }
export async function organizeNote(userId:number,id:number,change:{pinned?:boolean;archived?:boolean;weigh?:number},session:CloudSession){await readable(userId,id,session); const database=await cloudflareDatabase(); if(change.weigh!==undefined){await database.execute("UPDATE notes SET weigh=? WHERE id=? AND user_id=?",[Math.floor(Number(change.weigh)),id,userId]);return getNote(userId,id,session);} const archived=change.archived===undefined?undefined:(change.archived?Date.now():null); if(change.pinned!==undefined)await database.execute("UPDATE notes SET pinned=?,updated_at=? WHERE id=? AND user_id=?",[change.pinned?1:0,Date.now(),id,userId]); if(change.archived!==undefined)await database.execute("UPDATE notes SET archived_at=?,pinned=?,updated_at=? WHERE id=? AND user_id=?",[archived,change.archived?0:1,Date.now(),id,userId]); return getNote(userId,id,session);}
export async function reorderNotes(userId:number, ids:number[], session:CloudSession){ await requireNotesAccess(userId); const database=await cloudflareDatabase(); const rows=await database.query<Record<string,unknown>>(`SELECT id,access_password FROM notes WHERE user_id=? AND id IN (${ids.map(()=>"?").join(",")})`,[userId,...ids]); const unlocked=new Set(rows.filter((row)=>{const pass=requirement(row.access_password); return !pass || session.unlockedNotes?.get(Number(row.id))===pass;}).map((row)=>Number(row.id))); const base=ids.length; for(const [index,noteId] of ids.entries()){ if(!unlocked.has(noteId))continue; await database.execute("UPDATE notes SET weigh=? WHERE id=? AND user_id=?",[(base-index)*10,noteId,userId]); } return {ok:true}; }
export async function saveNote(session:CloudSession, body:string, manifest: { revision?: number; title?: string|null; accessPassword?: string|null; accessHint?: string }, files: Array<{name:string;type:string;size:number;key:string}>, noteId?:number):Promise<NoteSaveResult>{await assertActiveSession(session); await requireNotesAccess(session.userId); if(body.includes("\0"))throw new AppError("笔记正文不能包含空字符"); const database=await cloudflareDatabase(); const old=noteId===undefined?null:await loadNote(session.userId,noteId); const existing=old?await database.query<Record<string,unknown>>("SELECT * FROM attachments WHERE note_id=? AND user_id=? ORDER BY position,id",[noteId,session.userId]):[]; const updatedAt=Math.max(Date.now(),Number(old?.updated_at??0)+1); const password=manifest.accessPassword===undefined?requirement(old?.access_password):await makeNotePassword(manifest.accessPassword); const access=password&&manifest.accessHint?`${password}\n${manifest.accessHint}`:password; const providedTitle = manifest.title != null ? String(manifest.title).trim() : undefined;
const singleMediaTitle = noteSingleMediaTitle(body, files);
let title: string;
if (providedTitle) { title = providedTitle; }
else if (old) { title = providedTitle === "" ? (singleMediaTitle ?? "无标题笔记") : String(old.title ?? ""); }
else { title = singleMediaTitle ?? (providedTitle === "" ? "无标题笔记" : noteTitle(body)); } let id:number; if(old){id=Number(old.id); await database.execute("UPDATE notes SET body=?,title=?,updated_at=?,access_password=? WHERE id=? AND user_id=?",[body,title,updatedAt,access,id,session.userId]);} else {const r=await database.execute("INSERT INTO notes(user_id,body,title,weigh,created_at,updated_at,pinned,archived_at,access_password) VALUES(?,?,?,0,?,?,0,NULL,?)",[session.userId,body,title,updatedAt,updatedAt,access]); id=Number(r.lastInsertRowid);} const keep=new Set(files.map((file)=>file.key)); for(const item of existing)if(!keep.has(String(item.storage_key??item.data)))await database.execute("DELETE FROM attachments WHERE id=? AND user_id=?",[item.id,session.userId]); for(const [position,file] of files.entries()){const key=file.key; const prior=existing.find((item)=>String(item.storage_key??item.data)===key); if(prior)await database.execute("UPDATE attachments SET position=? WHERE id=?",[position,prior.id]); else await database.execute("INSERT INTO attachments(user_id,scope,name,type,size,position,data,storage_key,note_id) VALUES(?,?,?,?,?,?,?,?,?)",[session.userId,"note",file.name,file.type,file.size,position,key,key,id]);} if(password)session.unlockedNotes?.delete(id); return {id,updatedAt,locked:!!password,accessHint:hint(access)};}
export async function deleteManagedNote(userId: number, id: number) {
  const database = await cloudflareDatabase();
  const storage = await getObjectStorage();
  const [files, deletion] = await database.batch([
    { sql: "SELECT storage_key, data FROM attachments WHERE note_id = ? AND user_id = ?", params: [id, userId] },
    { sql: "DELETE FROM notes WHERE id = ? AND user_id = ?", params: [id, userId] },
  ]);
  if (!deletion.meta?.changes) throw new AppError("笔记不存在", 404);
  await Promise.all((files.results ?? []).map(async (file) => {
    const key = attachmentStorageKey({ storageKey: file.storage_key as string | null, data: String(file.data) });
    try { await storage.delete(key); }
    catch (error) { console.error("Failed to remove attachment object", error); }
  }));
  return { ok: true };
}

export async function deleteNote(userId: number, id: number, session: CloudSession) {
  await readable(userId, id, session);
  const result = await deleteManagedNote(userId, id);
  session.unlockedNotes?.delete(id);
  return result;
}

export const accessHintSchema = z.string().trim().max(NOTE_ACCESS_HINT_MAX_LENGTH);
export async function noteCalendar(userId: number, edges: number[], q: string | undefined, archived: boolean, session: CloudSession) { void session;
  const rows = await (await cloudflareDatabase()).query<Record<string, unknown>>("SELECT * FROM notes WHERE user_id=? ORDER BY updated_at DESC,id DESC", [userId]);
  const term = q?.trim().toLowerCase();
  const matches = rows.filter((row) => (archived ? !!row.archived_at : !row.archived_at) && (!term || String(row.body).toLowerCase().includes(term) || String(row.title ?? "").toLowerCase().includes(term)));
  return edges.slice(0, -1).map((start, index) => {
    const end = edges[index + 1];
    return matches.some((row) => Number(row.updated_at) >= start && Number(row.updated_at) < end);
  });
}
