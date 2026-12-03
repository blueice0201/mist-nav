"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Eye, EyeOff, LockKeyhole, Loader2, ShieldCheck, UsersRound } from "lucide-react";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "@/lib/utils";
import { registerInput, loginInput, profileInput, registrationEmailCodeInput, usernameInput } from "@/lib/account";
import type { SessionStatus, UserProfile } from "@/lib/types";
import { SpaceFields, SpaceIcon, defaultProfile } from "./space-profile";

type RememberedAccount = Pick<UserProfile, "username" | "spaceIcon">;
type SignupStep = "account" | "profile";

const rememberedAccountInput = profileInput.pick({ spaceIcon: true }).extend({ username: usernameInput });

export function AuthDialog({ open, onOpenChange, status, admin = false, onSuccess }: { open: boolean; onOpenChange: (open: boolean) => void; status: SessionStatus; admin?: boolean; onSuccess: () => Promise<void> }) {
  const [signup, setSignup] = useState(false);
  const [signupStep, setSignupStep] = useState<SignupStep>("account");
  const [customizationOpen, setCustomizationOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [profile, setProfile] = useState(defaultProfile);
  const [verificationEnabled, setVerificationEnabled] = useState<boolean | null>(null);
  const [emailCode, setEmailCode] = useState("");
  const [emailChallenge, setEmailChallenge] = useState("");
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [twoFactorRequired, setTwoFactorRequired] = useState(false);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [rememberedAccount, setRememberedAccount] = useState<RememberedAccount | null>(null);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const rememberedRef = useRef<RememberedAccount | null>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const emailCodeRef = useRef<HTMLInputElement>(null);
  const signupFormRef = useRef<HTMLFormElement>(null);
  const signupErrorRef = useRef<HTMLParagraphElement>(null);
  const codeRequest = useRef<AbortController | null>(null);
  const usernameId = useId();
  const emailCodeId = useId();
  const signupStepsId = useId();
  const setup = admin && !status.initialized;
  const registering = signup && status.initialized && status.registrationOpen && !admin;
  const needsEmailCode = registering && (verificationEnabled ?? status.registrationEmailVerificationEnabled);
  const retryAfter = Math.max(0, Math.ceil((retryAt - now) / 1000));
  const creating = setup || registering;
  const available = status.initialized || setup;
  const rememberedLogin = !admin && available && !creating && !switchingAccount && !!rememberedAccount;
  const loginUsername = rememberedLogin && rememberedAccount ? rememberedAccount.username : username;

  useEffect(() => {
    const viewport = window.visualViewport;
    const dialog = signupFormRef.current?.closest<HTMLElement>(".registration-dialog");
    if (!open || !registering || !viewport || !dialog) return;
    const sync = () => {
      // Do not lock the dialog to the visual viewport while the user pinch-zooms.
      if (viewport.scale !== 1) {
        dialog.style.removeProperty("--signup-visible-height");
        dialog.style.removeProperty("--signup-visible-center");
        return;
      }
      dialog.style.setProperty("--signup-visible-height", `${viewport.height}px`);
      dialog.style.setProperty("--signup-visible-center", `${viewport.offsetTop + viewport.height / 2}px`);
    };
    sync();
    viewport.addEventListener("resize", sync);
    viewport.addEventListener("scroll", sync);
    return () => {
      viewport.removeEventListener("resize", sync);
      viewport.removeEventListener("scroll", sync);
      dialog.style.removeProperty("--signup-visible-height");
      dialog.style.removeProperty("--signup-visible-center");
    };
  }, [open, registering]);

  useEffect(() => {
    if (!open || !registering || !error) return;
    const frame = requestAnimationFrame(() => signupErrorRef.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [open, registering, error, signupStep]);

  useEffect(() => {
    if (emailChallenge) emailCodeRef.current?.focus();
  }, [emailChallenge]);

  useEffect(() => {
    if (!open || !registering) return;
    const controller = new AbortController();
    void api<SessionStatus>("session", { signal: controller.signal }).then((value) => {
      if (!controller.signal.aborted) setVerificationEnabled((current) => current ?? value.registrationEmailVerificationEnabled);
    }).catch(() => { /* Server still enforces its current settings at submission. */ });
    return () => { controller.abort(); codeRequest.current?.abort(); };
  }, [open, registering]);

  useEffect(() => {
    if (!open || !registering || !retryAt) return;
    const timer = setInterval(() => {
      const time = Date.now(); setNow(time);
      if (time >= retryAt) setRetryAt(0);
    }, 1000);
    return () => clearInterval(timer);
  }, [open, registering, retryAt]);

  useEffect(() => {
    if (!open || !available || twoFactorRequired || (creating && signupStep === "profile")) return;
    const frame = requestAnimationFrame(() => {
      (rememberedLogin ? passwordRef : usernameRef).current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, available, rememberedLogin, creating, signupStep, twoFactorRequired]);

  useEffect(() => {
    if (setup) return;
    if (!admin && status.authenticated && status.user) {
      // Only retain display information from a successfully authenticated account.
      rememberedRef.current = { username: status.user.username, spaceIcon: status.user.spaceIcon };
      try { localStorage.setItem("mist-last-account", JSON.stringify(rememberedRef.current)); } catch { /* account storage is optional */ }
    }
    const timer = setTimeout(() => {
      let account = admin ? null : rememberedRef.current;
      let lastUsername = "";
      try {
        lastUsername = localStorage.getItem("mist-last-username") || "";
        if (!admin && !account) {
          const parsed = rememberedAccountInput.safeParse(JSON.parse(localStorage.getItem("mist-last-account") || "null"));
          if (parsed.success) account = parsed.data;
        }
      } catch { /* account storage is optional */ }
      rememberedRef.current = account;
      setRememberedAccount(account);
      setSwitchingAccount(false);
      setUsername(account?.username || lastUsername);
    }, 0);
    return () => clearTimeout(timer);
  }, [open, setup, admin, status.authenticated, status.user]);

  function clearSecret() {
    codeRequest.current?.abort();
    codeRequest.current = null;
    setSendingCode(false);
    setVerificationEnabled(null);
    setEmailCode("");
    setEmailChallenge("");
    setRetryAt(0);
    setPassword("");
    setConfirmation("");
    setVisible(false);
    setError("");
    setTwoFactorRequired(false);
    setCode("");
    setRecovery(false);
    setSignupStep("account");
  }

  async function sendRegistrationCode() {
    if (!needsEmailCode || retryAfter > 0 || codeRequest.current) return;
    const parsed = registrationEmailCodeInput.safeParse({ email: profile.email ?? "" });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    const controller = new AbortController();
    codeRequest.current = controller;
    setError(""); setSendingCode(true);
    try {
      const result = await api<{ challenge: string; retryAfter: number }>("auth/register/email-code", { method: "POST", body: JSON.stringify(parsed.data), signal: controller.signal });
      if (controller.signal.aborted) return;
      const time = Date.now();
      setEmailCode(""); setEmailChallenge(result.challenge); setNow(time); setRetryAt(time + result.retryAfter * 1000);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && err.code === "EMAIL_VERIFICATION_UNAVAILABLE") {
        setVerificationEnabled(false);
        setEmailCode(""); setEmailChallenge("");
        return;
      }
      setError(err instanceof Error ? err.message : "验证码发送失败，请稍后重试");
    } finally {
      if (codeRequest.current === controller) { codeRequest.current = null; setSendingCode(false); }
    }
  }

  function validateAccountStep() {
    setError("");
    if (password !== confirmation) {
      setError("两次输入的密码不一致");
      return false;
    }
    const schema = registerInput.pick({ username: true, password: true, email: true });
    const parsed = schema.safeParse({ username, password, email: profile.email });
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return false;
    }
    if (needsEmailCode) {
      if (!parsed.data.email) { setError("请填写注册邮箱"); return false; }
      if (!emailChallenge) { setError("请先点击「获取验证码」"); return false; }
      if (!/^\d{6}$/.test(emailCode)) { setError("请输入 6 位邮箱验证码"); return false; }
    }
    return true;
  }

  function returnToAccountStep() {
    setError("");
    setSignupStep("account");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || sendingCode) return;
    setError("");
    if (creating && signupStep === "account") {
      if (validateAccountStep()) {
        setCustomizationOpen(false);
        setSignupStep("profile");
      }
      return;
    }
    if (creating && password !== confirmation) {
      setSignupStep("account");
      setError("两次输入的密码不一致");
      return;
    }
    const input = creating ? { username, password, ...profile, ...(needsEmailCode ? { emailCode, emailChallenge } : {}) } : { username: loginUsername, password, ...(twoFactorRequired ? { code: code.trim() } : {}) };
    const schema = creating ? registerInput : loginInput;
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      const field = parsed.error.issues[0].path[0];
      if (creating && (field === "username" || field === "password" || field === "email")) setSignupStep("account");
      if (registering && field === "spaceIcon") {
        setCustomizationOpen(true);
        setError("请填写有效的 HTTP / HTTPS 图标网址，或选择预设图标。");
      } else {
        setError(parsed.error.issues[0].message);
      }
      return;
    }
    if (!creating) {
      try { localStorage.setItem("mist-last-username", parsed.data.username); } catch { /* account storage is optional */ }
    }
    setBusy(true);
    try {
      await api(`auth/${setup ? "setup" : creating ? "register" : "login"}`, { method: "POST", body: JSON.stringify(parsed.data) });
      clearSecret();
      await onSuccess();
      setSignup(false);
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === "TWO_FACTOR_REQUIRED") {
        setTwoFactorRequired(true);
        setError("");
      } else {
        if (registering && err instanceof ApiError && err.code === "REGISTRATION_EMAIL_VERIFICATION_REQUIRED") {
          setVerificationEnabled(true);
          setSignupStep("account");
        }
        setError(err instanceof Error ? err.message : "操作失败，请重试");
      }
    } finally {
      setBusy(false);
    }
  }

  const title = !available ? "空间还在准备中" : setup ? "创建管理员空间" : creating ? "创建你的个人空间" : twoFactorRequired ? "验证你的身份" : "欢迎回到你的空间";
  const description = !available ? "管理员完成初始化后，即可登录；开放注册后可创建个人空间。" : creating ? undefined : twoFactorRequired ? "密码已验证，请完成两步验证后进入空间。" : admin ? "使用管理员账号登录，管理网站设置与注册权限。" : undefined;
  const submitLabel = busy ? "正在处理…" : setup ? "创建管理员" : creating ? "注册并进入空间" : twoFactorRequired ? "验证并登录" : "登录空间";

  const passwordField = <label className="field">密码<div className="password-input"><Input ref={passwordRef} name="password" autoComplete={creating ? "new-password" : "current-password"} type={visible ? "text" : "password"} placeholder={creating ? "至少 6 位，含字母和数字" : "输入账号密码"} minLength={creating ? 6 : 1} maxLength={256} required value={password} onChange={(e) => setPassword(e.target.value)} /><button type="button" aria-label={visible ? "隐藏密码" : "显示密码"} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></label>;
  const confirmationField = creating && <label className="field">确认密码<Input type="password" autoComplete="new-password" placeholder={registering ? "请再次输入密码" : undefined} minLength={6} maxLength={256} required value={confirmation} onChange={(e) => setConfirmation(e.target.value)} /></label>;

  const accountFields = <fieldset disabled={busy} className="space-fields form-stack">
    <div className="auth-account-stage" data-mode={rememberedLogin ? "remembered" : "edit"}>
      {!admin && !creating && rememberedAccount && <div className="auth-account-panel auth-identity" inert={!rememberedLogin} aria-hidden={!rememberedLogin}>
        <span className="auth-avatar"><SpaceIcon value={rememberedAccount.spaceIcon} size={24} /></span>
        <div className="auth-identity-copy"><span>登录账号</span><strong>{rememberedAccount.username}</strong></div>
        <button type="button" className="auth-account-switch" onClick={() => { clearSecret(); setUsername(""); setSwitchingAccount(true); }}><UsersRound size={14} />切换账号</button>
      </div>}
      <div className="auth-account-panel auth-account-edit" inert={rememberedLogin} aria-hidden={rememberedLogin}>
        <div className="field"><div className="auth-account-label"><label htmlFor={usernameId}>账号</label>{!admin && !creating && rememberedAccount && <button type="button" className="auth-account-switch auth-account-return" onClick={() => { clearSecret(); setUsername(rememberedAccount.username); setSwitchingAccount(false); }}><ArrowLeft size={14} />返回原账号</button>}</div><Input id={usernameId} ref={usernameRef} name="username" autoComplete="username" disabled={rememberedLogin} required={!rememberedLogin} minLength={3} maxLength={32} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="3–32 位字母、数字、下划线或短横线" spellCheck={false} autoCapitalize="none" /></div>
      </div>
    </div>
    {rememberedLogin && <input type="hidden" name="username" autoComplete="username" value={loginUsername} />}
    {registering ? <div className="signup-passwords">{passwordField}{confirmationField}</div> : <>{passwordField}{confirmationField}</>}
    {creating && <div className={needsEmailCode ? "signup-email-row" : undefined}>
      <label className="field">{needsEmailCode ? "邮箱" : "邮箱（选填）"}<Input type="email" name="email" autoComplete="email" required={needsEmailCode} readOnly={sendingCode} maxLength={320} value={profile.email ?? ""} placeholder="you@example.com" onChange={(e) => { setProfile({ ...profile, email: e.target.value }); setEmailChallenge(""); setEmailCode(""); setError(""); }} />{setup && <span className="field-help">添加证书时默认填入此邮箱，可单独修改通知邮箱。</span>}</label>
      {needsEmailCode && <Button type="button" variant="secondary" disabled={sendingCode || retryAfter > 0} onClick={() => void sendRegistrationCode()}>{sendingCode ? "正在发送…" : retryAfter > 0 ? `${retryAfter} 秒后重发` : emailChallenge ? "重新发送" : "获取验证码"}</Button>}
    </div>}
    {needsEmailCode && emailChallenge && <label className="field" htmlFor={emailCodeId}>邮箱验证码
      <Input ref={emailCodeRef} id={emailCodeId} name="emailCode" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6 位验证码" value={emailCode} onChange={(e) => setEmailCode(e.target.value.replace(/\D/g, ""))} />
    </label>}
    {needsEmailCode && <span className="sr-only" role="status">{emailChallenge ? "验证码已发送，10 分钟内有效。" : sendingCode ? "正在发送验证码" : ""}</span>}
  </fieldset>;

  return <Dialog open={open} onOpenChange={(value) => { if (!busy) { clearSecret(); setSignup(false); onOpenChange(value); } }}>
    <DialogContent className={`auth-dialog${creating ? " signup-dialog" : ""}${registering ? " registration-dialog" : ""}`} onPointerDownOutside={(event) => { if (registering) event.preventDefault(); }}>
      <DialogHeader title={title} description={description} icon={<span className="auth-emblem" aria-hidden="true"><LockKeyhole size={24} strokeWidth={1.5} /></span>} />
      <div className="auth-dialog-body">
      {available && <form ref={signupFormRef} onSubmit={submit} className="form-stack">
        {creating && !twoFactorRequired ? <>
          <ol className="signup-steps" aria-label="注册步骤" data-step={signupStep}>
            <li id={`${signupStepsId}-account`} aria-current={signupStep === "account" ? "step" : undefined}><span aria-hidden="true">1</span>账号信息</li>
            <li id={`${signupStepsId}-profile`} aria-current={signupStep === "profile" ? "step" : undefined}><span aria-hidden="true">2</span>空间资料</li>
          </ol>
          <div key={signupStep} className="signup-panel-viewport">
            {signupStep === "account" ? <div key="account" role="group" aria-labelledby={`${signupStepsId}-account`} className="signup-panel" data-direction="backward">
              {accountFields}
              {error && <p ref={signupErrorRef} className="form-error" role="alert">{error}</p>}
            </div> : <div key="profile" role="group" aria-labelledby={`${signupStepsId}-profile`} className="signup-panel" data-direction="forward">
              <SpaceFields value={profile} onChange={setProfile} disabled={busy} showEmail={false} customization={registering ? { open: customizationOpen, onOpenChange: setCustomizationOpen } : undefined} autoFocus />
              <div className="notice"><ShieldCheck size={17} /><p>密码用于加密凭据，请妥善保存。</p></div>
              {error && <p ref={signupErrorRef} className="form-error" role="alert">{error}</p>}
            </div>}
          </div>
          {signupStep === "account" ? <Button type="submit" className="w-full signup-next" disabled={sendingCode}><ArrowRight size={16} />下一步：填写空间资料</Button> :
            <div className="signup-actions"><Button type="button" variant="secondary" disabled={busy} onClick={returnToAccountStep}><ArrowLeft size={16} />上一步</Button><Button type="submit" disabled={busy}>{busy ? <Loader2 size={16} className="spin" /> : <ArrowRight size={16} />}{submitLabel}</Button></div>}
        </> : <>
          {!twoFactorRequired && accountFields}
          {twoFactorRequired && <div className="form-stack"><p className="field-help">{recovery ? "输入一组尚未使用的恢复码，使用后将立即失效。" : "输入验证器中的 6 位验证码；每 30 秒更新，已使用的验证码不可重复使用。"}</p><label className="field">{recovery ? "恢复码" : "两步验证码"}<Input key={recovery ? "recovery" : "totp"} autoFocus required autoComplete={recovery ? "off" : "one-time-code"} inputMode={recovery ? "text" : "numeric"} maxLength={recovery ? 24 : 6} minLength={recovery ? 20 : 6} pattern={recovery ? undefined : "[0-9]{6}"} value={code} onChange={(e) => setCode(e.target.value)} placeholder={recovery ? "xxxx-xxxx-xxxx-xxxx-xxxx" : "000000"} disabled={busy} /></label><div className="auth-switch-row"><button className="auth-mode-switch" type="button" disabled={busy} onClick={() => { setRecovery(!recovery); setCode(""); setError(""); }}>{recovery ? "使用验证器验证码" : "无法使用验证器？使用恢复码"}</button><button className="auth-mode-switch" type="button" disabled={busy} onClick={() => { setTwoFactorRequired(false); setCode(""); setError(""); }}>返回账号登录</button></div></div>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <Button type="submit" className="w-full" disabled={busy}>{busy ? <Loader2 size={16} className="spin" /> : <ArrowRight size={16} />}{submitLabel}</Button>
        </>}
      </form>}
      {!twoFactorRequired && status.initialized && status.registrationOpen && !admin && <button disabled={busy} type="button" className="auth-mode-switch" onClick={() => { clearSecret(); setSignup(!signup); }}>{creating ? "已有账号？登录空间" : "还没有账号？创建个人空间"}</button>}
      {available && !registering && <p className="auth-caption">闲置 30 分钟后自动锁定</p>}
      </div>
    </DialogContent>
  </Dialog>;
}
