export type AttachmentKeyRow = { data: string; storageKey?: string | null };
export function attachmentStorageKey(row: AttachmentKeyRow) { return row.storageKey || row.data; }
