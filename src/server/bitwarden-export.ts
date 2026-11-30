import { bitwardenExportKeyMessage, buildBitwardenExport, type BitwardenExportSite } from "../lib/bitwarden-export";

type ExportAccount = { status: number; passwordResetKey: string; authRef: string; salt: string; verifier: string };

export async function runBitwardenExport(userId: number, deps: {
  user: (id: number) => Promise<ExportAccount | null>;
  accountKey: (user: ExportAccount) => Promise<Uint8Array>;
  needsKey: (userId: number) => Promise<boolean>;
  read: (userId: number, key: Uint8Array | null) => Promise<BitwardenExportSite[]>;
}) {
  const account = await deps.user(userId);
  if (!account || account.status !== 1) return { ok: false as const, status: 404, message: "请选择有效用户" };
  let key: Uint8Array | null = null;
  if (await deps.needsKey(userId)) {
    if (!account.passwordResetKey) return { ok: false as const, status: 409, message: bitwardenExportKeyMessage, code: "EXPORT_KEY_UNAVAILABLE" };
    try { key = await deps.accountKey(account); }
    catch { return { ok: false as const, status: 409, message: bitwardenExportKeyMessage, code: "EXPORT_KEY_UNAVAILABLE" }; }
  }
  try {
    const body = buildBitwardenExport(await deps.read(userId, key));
    return { ok: true as const, status: 200, body, count: body.items.length };
  } finally { key?.fill(0); }
}
