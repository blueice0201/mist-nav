import { bitwardenImportBlock, type BitwardenPreparedSite, type BitwardenPreview, parseBitwardenExport } from "../lib/bitwarden-import";

type ImportAccount = { status: number; username: string; passwordResetKey: string; authRef: string; salt: string; verifier: string };
type ParsedRequest = { userId: number; commit: boolean; document: unknown };
export type BitwardenImportResponse =
  | { ok: true; status: number; body: { username: string; canCommit: boolean; blockedReason: string | null; created: BitwardenPreview["created"]; skipped: BitwardenPreview["skipped"] } | { imported: number } }
  | { ok: false; status: number; message: string; code?: string };

export async function runBitwardenImport(input: ParsedRequest, deps: {
  user: (id: number) => Promise<ImportAccount | null>;
  accountKey: (user: ImportAccount) => Promise<Uint8Array>;
  save: (userId: number, key: Uint8Array, sites: BitwardenPreparedSite[]) => Promise<number[]>;
}): Promise<BitwardenImportResponse> {
  const parsed = parseBitwardenExport(input.document);
  if (!parsed.ok) return { ok: false, status: 400, message: parsed.error };
  const account = await deps.user(input.userId);
  if (!account || account.status !== 1) return { ok: false, status: 404, message: "请选择有效用户" };
  let hasAccountKey = !parsed.preview.needsAccountKey;
  let key: Uint8Array | null = null;
  if (parsed.preview.needsAccountKey && account.passwordResetKey) {
    try { key = await deps.accountKey(account); hasAccountKey = true; }
    catch { hasAccountKey = false; }
  }
  const blockedReason = bitwardenImportBlock(parsed.preview, hasAccountKey);
  if (!input.commit) {
    key?.fill(0);
    return { ok: true, status: 200, body: { username: account.username, canCommit: blockedReason === null, blockedReason, created: parsed.preview.created, skipped: parsed.preview.skipped } };
  }
  if (blockedReason) { key?.fill(0); return { ok: false, status: parsed.preview.created.length ? 409 : 400, message: blockedReason, code: parsed.preview.needsAccountKey && !hasAccountKey ? "IMPORT_KEY_UNAVAILABLE" : undefined }; }
  try {
    const ids = await deps.save(input.userId, key ?? new Uint8Array(32), parsed.sites);
    return { ok: true, status: 201, body: { imported: ids.length } };
  } finally { key?.fill(0); }
}
