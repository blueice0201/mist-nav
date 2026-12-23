"use client";
import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, Mail, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { api } from "@/lib/utils";
import { mailSettingsInput, type MailSettings } from "@/lib/mail-settings";

export function MailSettingsForm() {
  const [saved, setSaved] = useState<MailSettings | null>(null); const [draft, setDraft] = useState<MailSettings | null>(null);
  const [password, setPassword] = useState(""); const [clearPassword, setClearPassword] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [message, setMessage] = useState("");
  const load = useCallback(async () => {
    setBusy(true); setError("");
    try { const value = await api<MailSettings>("mail-settings"); setSaved(value); setDraft(value); }
    catch (err) { setError(err instanceof Error ? err.message : "邮件设置加载失败"); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { const timer = setTimeout(() => void load(), 0); return () => clearTimeout(timer); }, [load]);
  function change<K extends keyof MailSettings>(key: K, value: MailSettings[K]) { setDraft((old) => old && ({ ...old, [key]: value })); setMessage(""); }
  async function save(event: React.FormEvent) {
    event.preventDefault(); setError(""); setMessage("");
    const parsed = mailSettingsInput.safeParse({ ...draft, password, clearPassword });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    setBusy(true);
    try { const value = await api<MailSettings>("mail-settings", { method: "PUT", body: JSON.stringify(parsed.data) }); setSaved(value); setDraft(value); setPassword(""); setClearPassword(false); setMessage("邮件设置已保存"); }
    catch (err) { setError(err instanceof Error ? err.message : "保存失败"); }
    finally { setBusy(false); }
  }
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft) || !!password || clearPassword;
  return <form className="admin-form mail-settings-form" onSubmit={save}>
    <div className="admin-section-heading"><h2><Mail size={18} />邮件功能</h2><p>配置用于用户邮箱验证和证书到期提醒的 SMTP 服务器。证书提醒的收件邮箱在各证书中设置。</p></div>
    {!draft ? <div role="status">{busy ? "正在加载邮件设置…" : <Button type="button" variant="secondary" onClick={() => void load()}>重新加载</Button>}</div> : <fieldset disabled={busy} className="admin-fields">
      <label className="registration-setting" htmlFor="mail-enabled"><div><strong>启用邮件功能</strong><p>启用并完成 SMTP 配置后，用户注册或变更邮箱时需验证。证书在到期前 7 天、3 天、1 天及过期后各提醒一次。</p></div><input id="mail-enabled" type="checkbox" role="switch" checked={draft.enabled} onChange={(e) => change("enabled", e.target.checked)} /><span className="registration-toggle" aria-hidden="true" /></label>
      <label className="field">SMTP 服务器<Input value={draft.host} onChange={(e) => change("host", e.target.value)} maxLength={253} placeholder="smtp.example.com" required={draft.enabled} /></label>
      <div className="form-row"><label className="field">端口<Input type="number" min={1} max={65535} required value={draft.port} onChange={(e) => change("port", Number(e.target.value))} /></label><div className="field"><span>连接加密</span><SearchSelect label="SMTP 连接加密" value={draft.security} onValueChange={(value) => change("security", value as MailSettings["security"])} options={[{ value: "tls", label: "TLS（通常为 465）" }, { value: "starttls", label: "STARTTLS（通常为 587）" }]} /></div></div>
      <label className="field">登录账号<Input autoComplete="off" maxLength={320} value={draft.username} onChange={(e) => change("username", e.target.value)} placeholder="邮箱账号，免认证服务器可留空" /></label>
      <label className="field">密码 / 授权码<Input type="password" autoComplete="new-password" maxLength={4096} disabled={clearPassword} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={draft.hasPassword ? "已保存，留空保留原密码" : "填写 SMTP 密码或邮箱授权码"} /></label>
      {draft.hasPassword && <label className="checkbox-field"><input type="checkbox" checked={clearPassword} onChange={(e) => setClearPassword(e.target.checked)} />清除已保存的密码</label>}
      <label className="field">发件邮箱<Input type="email" required={draft.enabled} maxLength={320} value={draft.from} onChange={(e) => change("from", e.target.value)} placeholder="notifications@example.com" /></label>
    </fieldset>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {draft && <div className="admin-save-row"><span role="status" className={message ? "admin-saved" : ""}>{message ? <><Check size={14} />{message}</> : dirty ? "有尚未保存的修改" : "设置已同步"}</span><Button type="submit" disabled={busy || !dirty}>{busy ? <Loader2 size={16} className="spin" /> : <Save size={16} />}保存邮件设置</Button></div>}
  </form>;
}
