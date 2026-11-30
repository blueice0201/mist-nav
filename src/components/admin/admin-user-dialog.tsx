"use client";

import { useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { adminUserInput, type AdminUser, type AdminUserInput } from "@/lib/admin";
import { api } from "@/lib/utils";

export function AdminUserDialog({ user, onClose, onSaved }: { user: AdminUser; onClose: () => void; onSaved: (username: string, clearedTwoFactor: boolean) => Promise<void> }) {
  const [value, setValue] = useState<AdminUserInput>({ username: user.username, email: user.email, spaceName: user.spaceName, password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const clearHelpId = useId();
  function change<K extends keyof AdminUserInput>(key: K, next: AdminUserInput[K]) { setValue((previous) => ({ ...previous, [key]: next })); setError(""); }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (busy || user.id === 1) return;
    const parsed = adminUserInput.safeParse(value);
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    setBusy(true); setError("");
    try {
      await api(`admin/users/${user.id}`, { method: "PUT", body: JSON.stringify(parsed.data) });
    } catch (err) {
      setError(err instanceof Error ? err.message : "用户信息保存失败，请重试。"); setBusy(false); return;
    }
    setBusy(false); onClose(); await onSaved(parsed.data.username, parsed.data.clearTwoFactor === true);
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}><DialogContent className="admin-user-dialog dialog-fixed-header">
    <DialogHeader title="编辑用户" description={`用户 ID：${user.id} · ${user.username}`} />
    <div className="dialog-scroll-body">
    <form className="form-stack" aria-busy={busy} onSubmit={submit}>
      <fieldset className="account-info-fields form-stack" disabled={busy || user.id === 1}>
        <label className="field">用户账号<Input name="username" autoComplete="off" autoCapitalize="none" spellCheck={false} required minLength={3} maxLength={32} value={value.username} onChange={(event) => change("username", event.target.value)} /><span className="field-help">3–32 位字母、数字、下划线或短横线，修改后使用新账号登录。</span></label>
        <label className="field">邮箱（选填）<Input type="email" name="email" autoComplete="off" maxLength={320} value={value.email} onChange={(event) => change("email", event.target.value)} /><span className="field-help">管理员修改邮箱无需验证码，留空可清除邮箱。</span></label>
        <label className="field">空间名称<Input name="spaceName" required maxLength={40} value={value.spaceName} onChange={(event) => change("spaceName", event.target.value)} /></label>
        <label className="field">重置密码（选填）<Input type="password" name="password" autoComplete="new-password" minLength={6} maxLength={256} placeholder="输入新密码，留空不重置" value={value.password} onChange={(event) => change("password", event.target.value)} /><span className="field-help">无需原密码。至少 6 位，需含字母和数字。重置后该用户需重新登录，已有加密数据会使用新密码重新加密。</span></label>
        <div className="admin-user-factor-option">
          <label className="checkbox-field">
            <input type="checkbox" name="clearTwoFactor" checked={value.clearTwoFactor === true} disabled={!user.twoFactorEnabled} aria-describedby={clearHelpId} onChange={(event) => change("clearTwoFactor", event.target.checked)} />
            清空两步验证
          </label>
          <p className="field-help" id={clearHelpId}>{user.twoFactorEnabled ? "保存后会关闭两步验证，使原验证器和恢复码失效，并要求该用户重新登录。" : "该用户尚未开启两步验证。"}</p>
        </div>
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>取消</Button><Button type="submit" disabled={busy || user.id === 1}>{busy && <Loader2 size={15} className="spin" />}{busy ? "正在保存…" : "保存修改"}</Button></div>
    </form>
    </div>
  </DialogContent></Dialog>;
}
