"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileDown, FileUp, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SearchSelect } from "@/components/ui/search-select";
import { bitwardenExportFilename } from "@/lib/bitwarden-export";
import { BITWARDEN_IMPORT_MAX_BYTES, type BitwardenImportUser } from "@/lib/bitwarden-import";
import { ApiError, api } from "@/lib/utils";

type Preview = {
  username: string;
  canCommit: boolean;
  blockedReason: string | null;
  created: { name: string; username: string; description: string; links: string[]; hasPassword: boolean; totp: "saved" | "empty"; warnings: string[] }[];
  skipped: { name: string; reason: string }[];
};

export function ImportPanel() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [users, setUsers] = useState<BitwardenImportUser[]>([]);
  const [userId, setUserId] = useState<number | "">("");
  const [fileName, setFileName] = useState("");
  const [document, setDocument] = useState<unknown>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [exportUserId, setExportUserId] = useState<number | "">("");
  const [exportError, setExportError] = useState("");
  const [exportBusy, setExportBusy] = useState(false);

  const loadUsers = useCallback(async () => {
    const result = await api<{ users: BitwardenImportUser[] }>("admin/import/users");
    setUsers(result.users);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => { void loadUsers().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "无法读取用户列表")); }, 0);
    return () => clearTimeout(timer);
  }, [loadUsers]);

  function resetPreview() {
    setPreview(null);
    setError("");
  }

  async function chooseFile(file?: File) {
    resetPreview();
    setDocument(null);
    setFileName("");
    if (!file) return;
    if (file.size > BITWARDEN_IMPORT_MAX_BYTES) { setError("导入文件不能超过 8 MB"); return; }
    try {
      const text = await file.text();
      setDocument(JSON.parse(text) as unknown);
      setFileName(file.name);
    } catch { setError("无法读取 JSON 文件"); }
  }

  async function submit(commit: boolean) {
    setError("");
    if (userId === "") { setError("请选择要写入的用户"); return; }
    if (document == null) { setError("请选择未加密的 Bitwarden JSON 文件"); return; }
    setBusy(true);
    try {
      if (!commit) {
        setPreview(await api<Preview>("admin/import/bitwarden", { method: "POST", body: JSON.stringify({ userId, commit: false, document }) }));
        return;
      }
      const result = await api<{ imported: number }>("admin/import/bitwarden", { method: "POST", body: JSON.stringify({ userId, commit: true, document }) });
      setPreview(null);
      setDocument(null);
      setFileName("");
      if (fileInput.current) fileInput.current.value = "";
      toast.success(`已导入 ${result.imported} 个站点`);
    } catch (reason) {
      setError(reason instanceof ApiError || reason instanceof Error ? reason.message : "导入未完成，请重试");
    } finally { setBusy(false); }
  }

  async function exportFile() {
    setExportError("");
    if (exportUserId === "") { setExportError("请选择要导出的用户"); return; }
    setExportBusy(true);
    try {
      const response = await fetch("/api/admin/export/bitwarden", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: exportUserId }), cache: "no-store" });
      if (response.status === 401) window.dispatchEvent(new Event("mist:locked"));
      if (!response.ok) {
        const data = await response.json().catch(() => ({})) as { error?: string; code?: string };
        throw new ApiError(data.error || "导出未完成，请重试", data.code);
      }
      const count = Number(response.headers.get("X-Export-Count"));
      const url = URL.createObjectURL(await response.blob());
      const link = window.document.createElement("a");
      link.href = url;
      link.download = bitwardenExportFilename();
      link.style.display = "none";
      window.document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      toast.success(Number.isFinite(count) ? `已导出 ${count} 个站点` : "已导出");
    } catch (reason) {
      setExportError(reason instanceof ApiError || reason instanceof Error ? reason.message : "导出未完成，请重试");
    } finally { setExportBusy(false); }
  }

  const userOptions = users.map((user) => ({ value: String(user.id), label: user.username, description: user.spaceName }));

  return <div className="admin-form">
    <div className="admin-section-heading"><h2>导入导出</h2><p>使用 Bitwarden 未加密 JSON。包含站点名称、网址、用户名、密码、备注和验证器，不含文件夹。</p></div>
    <fieldset disabled={busy} className="admin-fields">
      <h3 className="import-subhead">导入</h3>
      <div className="field">
        <span id="import-user-label">写入用户</span>
        <SearchSelect label="写入用户" value={userId === "" ? "" : String(userId)} onValueChange={(value) => { setUserId(value ? Number(value) : ""); resetPreview(); }} options={userOptions} placeholder="选择用户" searchPlaceholder="搜索用户…" disabled={busy} />
        <p className="field-help">密码和验证器使用该用户的账号密钥加密。该用户需要至少成功登录过一次。</p>
      </div>
      <div className="field">
        <span id="import-file-label">Bitwarden JSON</span>
        <div className="admin-icon-row">
          <Button type="button" variant="secondary" size="sm" aria-labelledby="import-file-label" onClick={() => fileInput.current?.click()}><FileUp size={14} />选择文件</Button>
          <span>{fileName || "尚未选择文件"}</span>
        </div>
        <input ref={fileInput} className="sr-only" type="file" accept="application/json,.json" aria-labelledby="import-file-label" onChange={(event) => { void chooseFile(event.target.files?.[0]); event.target.value = ""; }} />
        <p className="field-help">请选择导出时未加密的 .json 文件，最大 8 MB。</p>
      </div>
      <div className="import-actions">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => { void submit(false); }}>{busy ? <Loader2 size={16} className="spin" /> : null}预览</Button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {preview && <div className="import-preview">
        <p className="field-help">将写入 {preview.username}：新建 {preview.created.length} 个站点，跳过 {preview.skipped.length} 条。</p>
        {preview.blockedReason && <p className="form-error" role="alert">{preview.blockedReason}</p>}
        {preview.created.length > 0 && <div className="field"><span>将新建的站点</span><ul className="import-scroll">{preview.created.map((item, index) => <li key={`${item.name}-${index}`}>
          <strong>{item.name}</strong>
          <span>{item.username || "无用户名"} · {item.links.length} 个网址 · 密码{item.hasPassword ? "写入" : "留空"} · 验证器{item.totp === "saved" ? "写入" : "留空"}</span>
          {item.description && <p>{item.description}</p>}
          <ul className="import-links">{item.links.map((link) => <li key={link}>{link}</li>)}</ul>
          {item.warnings.map((warning) => <span key={warning} className="import-warning">{warning}</span>)}
        </li>)}</ul></div>}
        {preview.skipped.length > 0 && <div className="field"><span>跳过的条目</span><ul className="import-scroll">{preview.skipped.map((item, index) => <li key={`${item.name}-${index}`}><strong>{item.name}</strong><span className="import-warning">{item.reason}</span></li>)}</ul></div>}
        <Button type="button" disabled={busy || !preview.canCommit} onClick={() => { void submit(true); }}>确认导入</Button>
      </div>}
    </fieldset>
    <fieldset disabled={exportBusy} className="admin-fields import-export-fields">
      <h3 className="import-subhead">导出</h3>
      <div className="field">
        <span id="export-user-label">导出用户</span>
        <SearchSelect label="导出用户" value={exportUserId === "" ? "" : String(exportUserId)} onValueChange={(value) => { setExportUserId(value ? Number(value) : ""); setExportError(""); }} options={userOptions} placeholder="选择用户" searchPlaceholder="搜索用户…" disabled={exportBusy} />
        <p className="field-help">导出该用户的全部站点，包括已归档站点。浏览器会自动下载到默认下载目录，文件名以 bitwarden_export 开头。文件未加密，会保留多个网址和验证器密钥，不含文件夹。</p>
      </div>
      <div className="import-actions">
        <Button type="button" disabled={exportBusy} onClick={() => { void exportFile(); }}>{exportBusy ? <Loader2 size={16} className="spin" /> : <FileDown size={16} />}导出 JSON</Button>
      </div>
      {exportError && <p className="form-error" role="alert">{exportError}</p>}
    </fieldset>
  </div>;
}
