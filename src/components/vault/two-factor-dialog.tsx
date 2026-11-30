/* eslint-disable @next/next/no-img-element */
"use client";
import { useImperativeHandle, useState, type Ref } from "react";
import { Check, Copy, Loader2, ShieldCheck, Smartphone } from "lucide-react";
import { DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/utils";
import type { UserProfile } from "@/lib/types";
import { copyText } from "@/lib/clipboard";

type Setup = { secret: string; uri: string; qrCode: string; expiresAt: number };
type Result = { user: UserProfile; recoveryCodes: string[] };
export type TwoFactorSettingsHandle = { close: () => void };
export function TwoFactorSettings({ ref, user, onClose, onUpdate }: { ref?: Ref<TwoFactorSettingsHandle>; user: UserProfile; onClose: () => void; onUpdate: (user: UserProfile) => void }) {
  const [password, setPassword] = useState(""); const [code, setCode] = useState("");
  const [setup, setSetup] = useState<Setup | null>(null); const [codes, setCodes] = useState<string[]>([]);
  const [saved, setSaved] = useState(false); const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [message, setMessage] = useState("");
  function close() {
    if (busy) return;
    if (codes.length && !saved) { setError("请先保存恢复码，并勾选确认。"); return; }
    if (setup) void api("two-factor/setup", { method: "DELETE" }).catch(() => { /* Pending binding expires after ten minutes. */ });
    onClose();
  }
  useImperativeHandle(ref, () => ({ close }));
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); setMessage(""); setBusy(true);
    try {
      if (!user.twoFactorEnabled && !setup) {
        setSetup(await api<Setup>("two-factor/setup", { method: "POST", body: JSON.stringify({ password }) })); setPassword("");
      } else {
        const operation = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;
        const result = setup ? await api<Result>("two-factor/confirm", { method: "POST", body: JSON.stringify({ code }) })
          : await api<Result>(operation === "disable" ? "two-factor/disable" : "two-factor/recovery", { method: "POST", body: JSON.stringify({ password, code }) });
        setSetup(null); setPassword(""); setCode(""); setCodes(result.recoveryCodes); setSaved(false); onUpdate(result.user);
        setMessage(result.user.twoFactorEnabled ? "两步验证已开启，其他设备的登录已退出。" : "两步验证已关闭，其他设备的登录已退出。");
      }
    } catch (err) { setError(err instanceof Error ? err.message : "操作失败，请重试"); }
    finally { setBusy(false); }
  }
  return <div className="settings-subview two-factor-settings"><DialogHeader title={codes.length ? "保存你的恢复码" : setup ? "绑定验证器" : "账号两步验证"} description={codes.length ? "恢复码只显示这一次，请保存到安全的地方。" : "保护登录此空间的账号，与你保存的网站验证器相互独立。"} />
    <div className="settings-subview-body">
    {codes.length ? <div className="form-stack">
      <div className="two-factor-status"><ShieldCheck size={21} /><div><strong>两步验证已开启</strong><p>丢失验证器时，可用账号密码和任意一组未使用的恢复码登录。</p></div></div>
      <div className="recovery-code-grid" aria-label="一次性恢复码">{codes.map((value) => <code key={value}>{value}</code>)}</div>
      <Button variant="secondary" onClick={() => copyText(codes.join("\n"), "全部恢复码")}><Copy size={15} />复制全部恢复码</Button>
      <p className="field-help">每组仅可使用一次。重新生成后，旧恢复码全部失效。绑定时使用过的验证码也不可重复使用，请等待下一组。</p>
      <label className="checkbox-field"><input type="checkbox" checked={saved} onChange={(e) => { setSaved(e.target.checked); setError(""); }} />我已安全保存恢复码</label>
      {error && <p className="form-error" role="alert">{error}</p>}<Button disabled={!saved} onClick={close}><Check size={16} />完成</Button>
    </div> : <form className="form-stack" onSubmit={submit}>
      {!setup && <div className="two-factor-status"><span className={user.twoFactorEnabled ? "factor-enabled" : ""}><ShieldCheck size={23} /></span><div><strong>{user.twoFactorEnabled ? "已开启两步验证" : "尚未开启两步验证"}</strong><p>{user.twoFactorEnabled ? "登录需同时验证账号密码与验证码，或一次性恢复码。" : "开启后，登录时还需输入验证器中的 6 位验证码。"}</p></div></div>}
      {setup ? <>
        <div className="totp-enrollment"><img src={setup.qrCode} alt="用于绑定账号验证器的二维码" width={220} height={220} /><p><Smartphone size={15} />使用验证器扫描二维码</p></div>
        <div className="field"><span>或手动输入密钥</span><div className="enrollment-secret"><code>{setup.secret}</code><Button type="button" variant="ghost" size="icon" aria-label="复制绑定密钥" onClick={() => copyText(setup.secret, "绑定密钥")}><Copy size={15} /></Button></div><p className="field-help">选择基于时间的 TOTP（6 位、30 秒）。密钥与二维码仅在本次绑定时显示，10 分钟后过期。</p></div>
      </> : <label className="field">当前账号密码<Input required type="password" autoFocus autoComplete="current-password" maxLength={256} value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} placeholder="先确认是你本人操作" /></label>}
      {(setup || user.twoFactorEnabled) && <label className="field">{recovery && !setup ? "恢复码" : "验证器验证码"}<Input key={setup ? "setup" : recovery ? "recovery" : "totp"} autoFocus={!!setup} required autoComplete={recovery && !setup ? "off" : "one-time-code"} inputMode={recovery && !setup ? "text" : "numeric"} pattern={recovery && !setup ? undefined : "[0-9]{6}"} maxLength={recovery && !setup ? 24 : 6} minLength={recovery && !setup ? 20 : 6} value={code} onChange={(e) => setCode(e.target.value)} disabled={busy} placeholder={recovery && !setup ? "xxxx-xxxx-xxxx-xxxx-xxxx" : "000000"} /></label>}
      {user.twoFactorEnabled && !setup && <button type="button" className="auth-mode-switch" disabled={busy} onClick={() => { setRecovery(!recovery); setCode(""); setError(""); }}>{recovery ? "使用验证器验证码" : "无法使用验证器？使用恢复码"}</button>}
      {message && <p className="factor-success" role="status"><Check size={15} />{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {user.twoFactorEnabled && !setup ? <><p className="field-help">关闭后登录只需账号密码。更新恢复码或关闭两步验证，都会退出其他设备。</p><div className="dialog-actions"><Button type="submit" name="operation" value="recovery" variant="secondary" disabled={busy}>重新生成恢复码</Button><Button type="submit" name="operation" value="disable" variant="destructive" disabled={busy}>{busy ? <Loader2 size={15} className="spin" /> : null}关闭两步验证</Button></div></> : <Button type="submit" disabled={busy}>{busy ? <Loader2 size={15} className="spin" /> : <ShieldCheck size={16} />}{busy ? "正在处理…" : setup ? "验证并开启" : "开始绑定验证器"}</Button>}
    </form>}
    </div>
  </div>;
}
