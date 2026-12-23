/* eslint-disable @next/next/no-img-element */
"use client";
import { useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { ChevronDown, CloudFog, Orbit, Leaf, Star, Upload } from "lucide-react";
import { Input } from "@/components/ui/input";
import { InputSweep } from "@/components/ui/input-sweep";
import { Button } from "@/components/ui/button";
import { DialogHeader } from "@/components/ui/dialog";
import { profileInput, type ProfileInput, spaceIcons } from "@/lib/account";
import type { UserProfile } from "@/lib/types";
import { api } from "@/lib/utils";

const icons = { mist: CloudFog, orbit: Orbit, leaf: Leaf, star: Star };
const names = { mist: "雾屿", orbit: "星轨", leaf: "新叶", star: "星光" };
export function SpaceIcon({ value, size = 20 }: { value: string; size?: number }) {
  const Icon = icons[value as keyof typeof icons];
  if (Icon) return <Icon size={size} strokeWidth={1.6} aria-hidden="true" />;
  return <img className="space-icon-image" src={value} alt="" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />;
}
export const defaultProfile: ProfileInput = { email: "", spaceName: "", spaceIcon: "mist", spaceDescription: "" };
export function SpaceFields({ value, onChange, disabled, showEmail = true, autoFocus = false, customization }: { value: ProfileInput; onChange: (value: ProfileInput) => void; disabled?: boolean; showEmail?: boolean; autoFocus?: boolean; customization?: { open: boolean; onOpenChange: (open: boolean) => void } }) {
  const customizationId = useId();
  const collapseExtras = !!customization;
  const fileRef = useRef<HTMLInputElement>(null); const [error, setError] = useState("");
  function change(key: keyof ProfileInput, text: string) { onChange({ ...value, [key]: text }); }
  async function upload(file?: File) {
    setError(""); if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp", "image/x-icon", "image/vnd.microsoft.icon"].includes(file.type) || file.size > 48 * 1024) { setError("请选择 48 KB 以内的 PNG、JPG、WebP 或 ICO 图片"); return; }
    try {
      const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); });
      change("spaceIcon", data);
    } catch { setError("图标读取失败，请重新选择"); }
  }
  const builtInIcon = spaceIcons.some((icon) => icon === value.spaceIcon);
  const uploadedIcon = /^data:image\//i.test(value.spaceIcon);
  const iconUrl = collapseExtras ? builtInIcon || uploadedIcon ? "" : value.spaceIcon : /^https?:/i.test(value.spaceIcon) ? value.spaceIcon : "";
  const showPreview = !builtInIcon && (!collapseExtras || profileInput.shape.spaceIcon.safeParse(value.spaceIcon).success);
  const extras = <>
    <div className="field"><span>空间图标</span><div className="space-icon-options" role="group" aria-label="选择空间图标">{spaceIcons.map((icon) => <button key={icon} type="button" className={value.spaceIcon === icon ? "selected" : ""} aria-label={names[icon]} aria-pressed={value.spaceIcon === icon} onClick={() => change("spaceIcon", icon)}><SpaceIcon value={icon} /></button>)}<Button type="button" variant="secondary" size="sm" onClick={() => fileRef.current?.click()}><Upload size={14} />上传</Button>{showPreview && <span className="custom-space-icon"><SpaceIcon key={value.spaceIcon} value={value.spaceIcon} /></span>}</div>
      <input ref={fileRef} type="file" className="sr-only" tabIndex={-1} aria-label="上传空间图标" accept="image/png,image/jpeg,image/webp,image/x-icon,image/vnd.microsoft.icon,.ico" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ""; }} />
      {/* Registration uses the shared schema so a collapsed URL field cannot block submission invisibly. */}
      <Input aria-label="空间图标网址" type={collapseExtras ? "text" : "url"} inputMode="url" maxLength={2048} placeholder="也可以填写图标网址 https://…" value={iconUrl} onChange={(e) => change("spaceIcon", e.target.value || "mist")} />
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
    <label className="field">空间简述（选填）<span className="input-frame"><textarea className="ui-input space-description-input" maxLength={160} rows={2} value={value.spaceDescription} placeholder="写一句话，介绍你的空间，也可以留空" onChange={(e) => change("spaceDescription", e.target.value)} /><InputSweep /></span><span className="field-help">{value.spaceDescription.length} / 160</span></label>
  </>;
  return <fieldset className="space-fields form-stack" disabled={disabled}>
    {showEmail && <label className="field">邮箱（选填）<Input type="email" autoComplete="email" maxLength={320} value={value.email ?? ""} placeholder="you@example.com" onChange={(e) => change("email", e.target.value)} /><span className="field-help">添加证书时默认填入此邮箱，可单独修改通知邮箱。</span></label>}
    <label className="field">空间名称<Input autoFocus={autoFocus} required maxLength={40} value={value.spaceName} placeholder="例如：我的数字花园" onChange={(e) => change("spaceName", e.target.value)} /></label>
    {customization ? <div className="signup-customize">
      <button type="button" className="signup-customize-toggle" aria-expanded={customization.open} aria-controls={customizationId} onClick={() => customization.onOpenChange(!customization.open)}>
        <span>自定义空间 <small>（选填）</small></span><ChevronDown size={16} aria-hidden="true" />
      </button>
      <div id={customizationId} className="signup-customize-panel" data-state={customization.open ? "open" : "closed"} inert={!customization.open}>
        <div className="signup-customize-clip"><div className="form-stack">{extras}</div></div>
      </div>
    </div> : extras}
  </fieldset>;
}
export type ProfileSettingsHandle = { close: () => void };
export function ProfileSettings({ ref, user, onClose, onSave }: { ref?: Ref<ProfileSettingsHandle>; user: UserProfile; onClose: () => void; onSave: (user: UserProfile) => void }) {
  const [value, setValue] = useState<ProfileInput>({ spaceName: user.spaceName, spaceIcon: user.spaceIcon, spaceDescription: user.spaceDescription });
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  useImperativeHandle(ref, () => ({ close: () => { if (!busy) onClose(); } }));
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError(""); const parsed = profileInput.safeParse(value);
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    setBusy(true);
    try { onSave(await api<UserProfile>("profile", { method: "PUT", body: JSON.stringify(parsed.data) })); onClose(); }
    catch (err) { setError(err instanceof Error ? err.message : "保存失败"); } finally { setBusy(false); }
  }
  return <div className="settings-subview profile-settings"><DialogHeader title="编辑个人空间" description={`账号：${user.username}`} /><div className="settings-subview-body"><form className="form-stack" onSubmit={submit}><SpaceFields value={value} onChange={setValue} disabled={busy} showEmail={false} autoFocus />{error && <p className="form-error" role="alert">{error}</p>}<Button type="submit" disabled={busy}>{busy ? "正在保存…" : "保存空间资料"}</Button></form></div></div>;
}
