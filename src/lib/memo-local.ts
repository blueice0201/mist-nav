import { MEMO_TEXT_LIMIT, type MemoAttachment } from "./memo";

const COOKIE = "mist_memo";
const COOKIE_PARTS = 3;
export type LocalAttachment = MemoAttachment & { file: Blob };
const secure = () => location.protocol === "https:" ? "; Secure" : "";
export function readMemoCookie(): string {
  const cookies = new Map(document.cookie.split("; ").map((item) => { const at = item.indexOf("="); return [item.slice(0, at), item.slice(at + 1)]; }));
  const encoded = Array.from({ length: COOKIE_PARTS }, (_, i) => cookies.get(`${COOKIE}_${i}`) ?? "").join("");
  if (!encoded) return "";
  try { return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))).slice(0, MEMO_TEXT_LIMIT); }
  catch { throw new Error("本地备忘录 Cookie 已损坏，请检查浏览器数据"); }
}
export function writeMemoCookie(text: string) {
  if (text.length > MEMO_TEXT_LIMIT) throw new Error(`备忘录最多 ${MEMO_TEXT_LIMIT} 字`);
  const encoded = btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""));
  const parts = Array.from({ length: COOKIE_PARTS }, (_, i) => encoded.slice(i * 3000, (i + 1) * 3000));
  for (const [i, value] of parts.entries()) document.cookie = `${COOKIE}_${i}=${value}; Path=/; SameSite=Strict; Max-Age=${value ? 60 * 60 * 24 * 30 : 0}${secure()}`;
  if (readMemoCookie() !== text) throw new Error("Cookie 保存失败，请允许本站使用 Cookie");
}
async function attachmentStore<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("mist-memo", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("draft");
    open.onerror = () => reject(new Error("无法打开本地附件存储"));
    open.onsuccess = () => {
      const database = open.result; const transaction = database.transaction("draft", mode);
      const request = action(transaction.objectStore("draft"));
      transaction.oncomplete = () => { database.close(); resolve(request.result); };
      transaction.onabort = transaction.onerror = () => { database.close(); reject(new Error("本地附件保存失败，请检查浏览器存储空间")); };
    };
  });
}
export async function readLocalAttachments(): Promise<LocalAttachment[]> {
  return (await attachmentStore<LocalAttachment[] | undefined>("readonly", (store) => store.get("attachments"))) ?? [];
}
export async function writeLocalAttachments(files: LocalAttachment[]) {
  await attachmentStore("readwrite", (store) => store.put(files, "attachments"));
}
