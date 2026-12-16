"use client";
import { useEffect, useId, useImperativeHandle, useState, type Ref } from "react";
import { Loader2 } from "lucide-react";
import { DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { accountEmailCodeInput, accountInfoInput, changePasswordInput, type AccountInfoInput } from "@/lib/account";
import type { UserProfile } from "@/lib/types";
import { api, ApiError } from "@/lib/utils";

export type AccountInfoSettingsHandle = { close: () => void };
export function AccountInfoSettings({ ref, user, onClose, onSave }: { ref?: Ref<AccountInfoSettingsHandle>; user: UserProfile; onClose: () => void; onSave: (user: UserProfile) => void }) {
  const [value, setValue] = useState<AccountInfoInput>({ username: user.username, email: user.email });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editingPassword, setEditingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [verificationEnabled, setVerificationEnabled] = useState<boolean | null>(null);
  const [configError, setConfigError] = useState("");
  const [configVersion, setConfigVersion] = useState(0);
  const [emailCode, setEmailCode] = useState("");
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState("");
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const usernameHelpId = useId();
  const codeId = useId();
  const codeHelpId = useId();
  const changedEmail = value.email.trim() !== user.email;
  const needsCode = verificationEnabled === true && changedEmail;
  const pending = busy || sending;
  const retryAfter = Math.max(0, Math.ceil((retryAt - now) / 1000));
  const codeHelp = verificationEnabled === null ? "正在检查邮箱验证设置…"
    : !verificationEnabled ? "系统未开启邮箱验证，无需验证码。"
    : !changedEmail ? "邮箱未修改，无需验证码。"
    : sentTo ? `验证码已发送至 ${sentTo}，10 分钟内有效。`
    : !value.email.trim() ? "清空邮箱时，验证码将发送至原邮箱。"
    : "修改邮箱后，请获取验证码完成验证。";
  useEffect(() => {
    const controller = new AbortController();
    api<{ emailVerificationEnabled: boolean; retryAfter: number }>("profile/account", { signal: controller.signal }).then((status) => {
      if (controller.signal.aborted) return;
      setVerificationEnabled(status.emailVerificationEnabled); setNow(Date.now()); setRetryAt(status.retryAfter ? Date.now() + status.retryAfter * 1000 : 0);
    }).catch(() => { if (!controller.signal.aborted) setConfigError("邮箱验证设置加载失败，请重试"); });
    return () => controller.abort();
  }, [configVersion]);
  useEffect(() => {
    if (!retryAt) return;
    const timer = setInterval(() => { const time = Date.now(); setNow(time); if (time >= retryAt) clearInterval(timer); }, 1000);
    return () => clearInterval(timer);
  }, [retryAt]);
  function close() {
    if (!pending) onClose();
  }
  useImperativeHandle(ref, () => ({ close }));
  async function sendCode() {
    if (!needsCode || pending || retryAfter) return;
    setError("");
    const parsed = accountEmailCodeInput.safeParse({ email: value.email });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    setSending(true); setSentTo("");
    try {
      const result = await api<{ retryAfter: number }>("profile/account/email-code", { method: "POST", body: JSON.stringify(parsed.data) });
      setEmailCode(""); setSentTo(parsed.data.email || user.email); setNow(Date.now()); setRetryAt(Date.now() + result.retryAfter * 1000);
    } catch (err) {
      if (err instanceof ApiError && err.code === "EMAIL_VERIFICATION_UNAVAILABLE") setVerificationEnabled(false);
      if (err instanceof ApiError && err.code === "EMAIL_CODE_RATE_LIMITED") { setNow(Date.now()); setRetryAt(Date.now() + 60000); }
      setError(err instanceof Error ? err.message : "验证码发送失败，请稍后重试");
    } finally { setSending(false); }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (pending || verificationEnabled === null) return; setError("");
    const parsed = accountInfoInput.safeParse({ ...value, ...(needsCode ? { emailCode } : {}) });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    if (needsCode && !/^\d{6}$/.test(emailCode)) { setError("请输入 6 位邮箱验证码"); return; }
    setBusy(true);
    try {
      const updated = await api<UserProfile>("profile/account", { method: "PUT", body: JSON.stringify(parsed.data) });
      try { localStorage.setItem("mist-last-username", updated.username); } catch { /* Remembering the account is optional. */ }
      onSave(updated); onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === "EMAIL_VERIFICATION_REQUIRED") setVerificationEnabled(true);
      setError(err instanceof Error ? err.message : "账号信息保存失败，请重试");
    }
    finally { setBusy(false); }
  }
  async function submitPassword(event: React.FormEvent) {
    event.preventDefault(); if (pending) return; setError("");
    const parsed = changePasswordInput.safeParse({ currentPassword, password });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    if (password !== confirmation) { setError("两次输入的新密码不一致"); return; }
    setBusy(true);
    try {
      await api("profile/password", { method: "PUT", body: JSON.stringify(parsed.data) });
      setCurrentPassword(""); setPassword(""); setConfirmation(""); onClose();
    } catch (err) { setError(err instanceof Error ? err.message : "密码修改失败，请重试"); }
    finally { setBusy(false); }
  }
  if (editingPassword) return <div className="settings-subview account-info-settings">
    <DialogHeader title="修改账号密码" description="已有凭据和验证器会同步重新加密，其他设备需要重新登录。" />
    <div className="settings-subview-body">
    <form className="form-stack" aria-busy={pending} onSubmit={submitPassword}>
      <fieldset className="account-info-fields form-stack" disabled={pending}>
        <label className="field">当前密码<Input autoFocus type="password" name="currentPassword" autoComplete="current-password" required maxLength={256} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} /></label>
        <label className="field">新密码<Input type="password" name="newPassword" autoComplete="new-password" required minLength={6} maxLength={256} value={password} onChange={(event) => setPassword(event.target.value)} /><span className="field-help">至少 6 位，需含字母和数字。</span></label>
        <label className="field">确认新密码<Input type="password" name="confirmation" autoComplete="new-password" required minLength={6} maxLength={256} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><Button type="button" variant="ghost" disabled={pending} onClick={() => { setEditingPassword(false); setCurrentPassword(""); setPassword(""); setConfirmation(""); setError(""); }}>返回账号信息</Button><Button type="submit" disabled={pending}>{busy && <Loader2 size={15} className="spin" />}{busy ? "正在保存…" : "保存新密码"}</Button></div>
    </form>
    </div>
  </div>;
  return <div className="settings-subview account-info-settings">
      <DialogHeader title="编辑账号信息" description="修改登录用户名和联系邮箱。" />
      <div className="settings-subview-body">
      <form className="form-stack" aria-busy={pending} onSubmit={submit}>
        <fieldset className="account-info-fields form-stack" disabled={pending}>
          <label className="field">用户名<Input autoFocus aria-label="用户名" aria-describedby={usernameHelpId} name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required minLength={3} maxLength={32} value={value.username} onChange={(event) => setValue({ ...value, username: event.target.value })} /><span id={usernameHelpId} className="field-help">3–32 位字母、数字、下划线或短横线，字母自动转为小写。修改后请使用新用户名登录。</span></label>
          <label className="field">邮箱（选填）<Input type="email" aria-label="邮箱（选填）" name="email" autoComplete="email" maxLength={320} placeholder="you@example.com" value={value.email} onChange={(event) => { setValue({ ...value, email: event.target.value }); setEmailCode(""); setSentTo(""); setError(""); }} /></label>
          <div className="field">
            <label htmlFor={codeId}>邮箱验证码</label>
            <div className="email-code-row"><Input id={codeId} aria-label="邮箱验证码" aria-describedby={codeHelpId} name="emailCode" disabled={!needsCode} inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6 位验证码" value={emailCode} onChange={(event) => setEmailCode(event.target.value.replace(/\D/g, "").slice(0, 6))} /><Button type="button" variant="secondary" disabled={!needsCode || pending || retryAfter > 0} onClick={() => void sendCode()}>{sending ? <><Loader2 size={14} className="spin" />正在发送…</> : needsCode && retryAfter ? `${retryAfter}s 后重试` : "获取验证码"}</Button></div>
            <p id={codeHelpId} className="field-help email-code-status" role={configError ? "alert" : "status"}>{configError ? <>{configError}<Button type="button" variant="ghost" size="sm" onClick={() => { setConfigError(""); setConfigVersion((version) => version + 1); }}>重试</Button></> : codeHelp}</p>
          </div>
        </fieldset>
        {error && <p className="form-error" role="alert">{error}</p>}
        <Button type="button" variant="secondary" disabled={pending} onClick={() => { setEditingPassword(true); setError(""); }}>修改密码</Button>
        <div className="dialog-actions"><Button type="button" variant="ghost" disabled={pending} onClick={close}>取消</Button><Button type="submit" disabled={pending || verificationEnabled === null}>{busy && <Loader2 size={15} className="spin" />}{busy ? "正在保存…" : "保存账号信息"}</Button></div>
      </form>
      </div>
    </div>;
}
