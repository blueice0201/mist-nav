"use client";
import { useState } from "react";
import { Loader2, KeyRound } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { credentialInput } from "@/lib/validation";
import type { Credential, CredentialInput } from "@/lib/types";

export function CredentialEditor({ credential, defaultTitle = "", usageCount, onSave, onCancel, onBusyChange }: { credential?: Credential; defaultTitle?: string; usageCount: number; onSave: (value: CredentialInput, id?: number) => Promise<void>; onCancel: () => void; onBusyChange: (busy: boolean) => void }) {
  const [title, setTitle] = useState(credential?.title || defaultTitle); const [username, setUsername] = useState(credential?.username || "");
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  async function submit(event: React.FormEvent) {
    event.preventDefault(); event.stopPropagation(); if (busy) return; setError("");
    const parsed = credentialInput.safeParse({ title, username, password: clearPassword ? "" : password || (credential ? undefined : "") });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    setBusy(true); onBusyChange(true);
    try {
      await onSave(parsed.data, credential?.id);
      setUsername(""); setPassword(""); setClearPassword(false);
    }
    catch (err) { setError(err instanceof Error ? err.message : "保存失败"); } finally { setBusy(false); onBusyChange(false); }
  }
  return <form className="form-stack" onSubmit={submit}>
      {usageCount > 0 && <p className="field-help">有 {usageCount} 个站点选择过这份凭据。修改只更新凭据，不会改站点上已保存的账号密码。</p>}
      <fieldset className="credential-editor-fields form-stack" disabled={busy}>
      <label className="field">凭据名称<Input autoFocus placeholder="例如 个人开发账号" required maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="field">登录账号<Input autoComplete="off" placeholder="邮箱或用户名" maxLength={320} value={username} onChange={(e) => setUsername(e.target.value)} /></label>
      <label className="field">{credential ? "更换密码" : "密码"}<Input type="password" autoComplete="new-password" disabled={clearPassword} placeholder={credential?.hasPassword ? "留空保留原密码" : "网站的登录密码"} maxLength={4096} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      {credential?.hasPassword && <label className="checkbox-field"><input type="checkbox" checked={clearPassword} onChange={(e) => setClearPassword(e.target.checked)} />移除已保存的密码</label>}
      <p className="field-help"><KeyRound size={13} />密码加密保存。</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><Button variant="ghost" type="button" disabled={busy} onClick={onCancel}>取消{credential ? "编辑" : "新建"}</Button><Button type="submit" disabled={busy}>{busy && <Loader2 size={15} className="spin" />}{busy ? "正在保存…" : "保存凭据"}</Button></div>
      </fieldset>
    </form>;
}
